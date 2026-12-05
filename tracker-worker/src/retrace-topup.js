/*
  Top-up (Dec 5, 2026): what a store should order from Distro on top of Portal's own safety-stock auto-orders, so each steadily used
  part has about DAYS of cover. Read by Aethernet's Top-up purchase order (GET /v1/:store/tracker/retrace/topup).

  What Portal does on its own (seen at 914, Oct-Dec 2026): it puts an AUTO-ORDER pool PO ("Auto orders for safety stock") to Distro
  most days and merges it into that day's other POs, where its lines carry over (about 68% of units over 60 days, nearly all lately).
  It replaces reservations about 1 for 1, a day or so later, reservations on Arrivals included. It keeps asking for some parts Distro
  never fills. So a top-up fills only what that leaves short:

    use       labels used or sold (kind used | sold), source snapshot left out: the Oct 24-28 backfill put months of old sales on
              those days. rate = the higher of 28-day and 56-day use per day.
    target    ceil(rate x DAYS), only for parts used at least MIN_USE times in 56 days (a single use is not demand to stock for).
    position  available (Portal's qty, quarantine warehouses left out; reserved parts are already spoken for)
              + on order: open non-JIT, non-AUTO lines from the last INCOMING_DAYS (ordered - received - cancelled; the line's own
                remaining is unreliable), or Portal's inTransit if higher
              + AUTO-ORDER lines not merged yet (last PENDING_DAYS)
              + reservations of the last REPLACE_DAYS that no AUTO-ORDER line has replaced yet (Portal will).
    qty       target - position, when above 0.
    skip      'not_filled': Portal's AUTO-ORDER asked for it at least twice in 60 days and no PO line for it was ever received.
              'jit': last price >= JIT_PRICE and used at most JIT_MAX_USE times in 56 days: ordered per job instead.
  Only items marked Distro (inv_item_source, retrace-source.js) are listed; paused = how many in-scope items have no source yet.
  Nothing here writes: the browser makes the draft PO in Portal and a person confirms it there.
*/
import { parse } from './http.js';
import { IN_SCOPE, effective } from './retrace-source.js';
import { IGNORED_ITEMS } from './retrace.js';

export const DAYS = 14, MIN_USE = 3, JIT_PRICE = 150, JIT_MAX_USE = 4;
export const INCOMING_DAYS = 21, PENDING_DAYS = 3, REPLACE_DAYS = 2, PO_DAYS = 60, PRICE_DAYS = 180;
export const AUTO_POOL = 'AUTO-ORDER', JIT_POOL = 'JIT';
const CLOSED = new Set(['canceled', 'cancelled', 'received', 'invoiced']);
const DAY = 86400000;

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const ago = (now, days) => new Date(now - days * DAY).toISOString();

// Portal's quantities for one item, summed over its warehouses, quarantine (ids ending in Q) left out.
export function stock(qty) {
  const q = typeof qty === 'string' ? parse(qty) : qty, out = { available: 0, reserved: 0, inTransit: 0 };
  if (!q || typeof q !== 'object') return out;
  for (const [wh, v] of Object.entries(q)) {
    if (/q$/i.test(wh) || !v || typeof v !== 'object') continue;
    out.available += num(v.available); out.reserved += num(v.reserved); out.inTransit += num(v.inTransit);
  }
  return out;
}

// PO docs → one row per line: { id, at, status, pool, item, ordered, received, cancelled, price }.
export function poLines(docs) {
  const out = [];
  for (const d of docs) {
    const data = typeof d.data === 'string' ? parse(d.data) : d.data;
    if (!data || !Array.isArray(data.lines)) continue;
    const pool = (data.info && data.info.pool) || null;
    for (const l of data.lines) {
      if (!l || l.item == null) continue;
      out.push({ id: d.id, at: d.at, status: String(d.status || data.status || ''), pool, item: String(l.item),
        ordered: num(l.ordered), received: num(l.received), cancelled: num(l.cancelled), price: num(l.price) });
    }
  }
  return out;
}

/*
  The plan from plain facts (pure, tested on its own).
    items     [{ item, name, qty }] in-scope Distro items
    use       Map item → { u28, u56 }
    lines     poLines() of the store's POs from the last PRICE_DAYS
    reserved  Map item → labels reserved in the last REPLACE_DAYS
  → [{ item, name, used28, used56, available, reserved, onOrder, replacing, target, qty, price, skip }] with qty > 0, orders first.
*/
export function plan({ items, use, lines, reserved, now }) {
  const t = (iso) => Date.parse(iso) || 0;
  const since = (days) => now - days * DAY;
  const by = new Map();
  for (const l of lines) { if (!by.has(l.item)) by.set(l.item, []); by.get(l.item).push(l); }
  const out = [];
  for (const it of items) {
    const k = String(it.item), u = use.get(k) || { u28: 0, u56: 0 };
    if (u.u56 < MIN_USE) continue;
    const ls = by.get(k) || [], s = stock(it.qty);
    const rate = Math.max(u.u28 / 28, u.u56 / 56), target = Math.ceil(rate * DAYS - 1e-9);
    let incoming = 0, pending = 0, auto2 = 0, asks = 0, filled = false, price = null, priceAt = -1;
    for (const l of ls) {
      const at = t(l.at), open = Math.max(0, l.ordered - l.received - l.cancelled), auto = l.pool === AUTO_POOL;
      if (l.price > 0 && at > priceAt) { price = l.price; priceAt = at; }
      if (at < since(PO_DAYS)) continue;
      if (auto) {
        asks++;
        if (at >= since(REPLACE_DAYS)) auto2 += l.ordered;
        if (at >= since(PENDING_DAYS) && !CLOSED.has(l.status.toLowerCase())) pending += open;
      } else {
        if (l.received > 0) filled = true;
        if (l.pool !== JIT_POOL && at >= since(INCOMING_DAYS) && !CLOSED.has(l.status.toLowerCase())) incoming += open;
      }
    }
    const onOrder = Math.max(incoming, s.inTransit) + pending;
    const replacing = Math.max(0, num(reserved.get(k)) - auto2);
    const qty = target - (s.available + onOrder + replacing);
    if (qty <= 0) continue;
    const skip = asks >= 2 && !filled ? 'not_filled' : price != null && price >= JIT_PRICE && u.u56 <= JIT_MAX_USE ? 'jit' : null;
    out.push({ item: k, name: it.name || null, used28: u.u28, used56: u.u56, available: s.available, reserved: s.reserved,
      onOrder, replacing, target, qty, price, skip });
  }
  return out.sort((a, b) => (!!a.skip - !!b.skip) || (b.qty * (b.price || 0)) - (a.qty * (a.price || 0)) || a.item.localeCompare(b.item));
}

// Reads the store's facts from D1 and returns the plan. → { store, at, days, paused, lines }
export async function topup(T, store, now = Date.now()) {
  const all = (await T.prepare('SELECT item, name, category, qty FROM inv_items WHERE store = ? AND category IS NOT NULL').bind(store).all()).results
    .filter((x) => IN_SCOPE.test(x.category) && !IGNORED_ITEMS.includes(String(x.item).toLowerCase()));
  const src = new Map();
  const list = all.map((x) => String(x.item));
  for (let i = 0; i < list.length; i += 400) {
    const r = await T.prepare('SELECT item, manual, auto, conflict FROM inv_item_source WHERE item IN (SELECT value FROM json_each(?))').bind(JSON.stringify(list.slice(i, i + 400))).all();
    for (const x of r.results) src.set(String(x.item), effective(x));
  }
  let paused = 0;
  const items = [];
  for (const x of all) { const e = src.get(String(x.item)) || 'unset'; if (e === 'unset' || e === 'conflict') paused++; else if (e === 'distro') items.push(x); }
  const [u, d, r] = await T.batch([
    T.prepare(`SELECT item, COUNT(DISTINCT CASE WHEN at >= ?2 THEN label END) AS u28, COUNT(DISTINCT label) AS u56 FROM inv_movements
        WHERE store = ?1 AND kind IN ('used', 'sold') AND source <> 'snapshot' AND label IS NOT NULL AND at >= ?3 GROUP BY item`).bind(store, ago(now, 28), ago(now, 56)),
    T.prepare("SELECT id, status, at, data FROM inv_docs WHERE store = ? AND type = 'po' AND at >= ?").bind(store, ago(now, PRICE_DAYS)),
    T.prepare("SELECT item, COUNT(DISTINCT label) AS n FROM inv_movements WHERE store = ? AND kind = 'reserved' AND at >= ? GROUP BY item").bind(store, ago(now, REPLACE_DAYS)),
  ]);
  const use = new Map(u.results.map((x) => [String(x.item), { u28: num(x.u28), u56: num(x.u56) }]));
  const reserved = new Map(r.results.map((x) => [String(x.item), num(x.n)]));
  const lines = plan({ items, use, lines: poLines(d.results), reserved, now });
  return { store, at: new Date(now).toISOString(), days: DAYS, paused, lines };
}
