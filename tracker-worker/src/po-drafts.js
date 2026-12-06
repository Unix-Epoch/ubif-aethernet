/*
  Draft purchase orders made through Aethernet (Dec 5, 2026). Portal makes POs only from a signed-in browser, so the AI connector
  (mcp-worker) files a request here, and it waits until a person in Portal at the store opens it (the AI order card, src/69-topup.js)
  and files it: a Distro draft, or new lines on a draft Aethernet made. Nothing is picked up on its own: any Aethernet browser at the
  store can reach these routes, so a person choosing the request is the check. Nothing here or there ever confirms a PO: a person does that in
  Portal, which is what sends it to the vendor.

  Tables (migrations/2026-12-05-po-drafts.sql, 2026-12-06-po-request-source.sql): po_requests (the queue) and po_drafts (POs
  Aethernet made, the only ones a request may edit).
  Who sent it (Dec 6): source ai (the AI connector; the agent must sign it, signature) or admin (the admin site's Top-up tab). The
  store browser shows that on the AI order card's buttons and leaves it as a note on the PO in Portal (noteFor).
  Store side (mounted by retraceStore at /v1/:store/tracker/retrace/…):
    GET  /retrace/po-requests                → { requests: [{ id, kind, po, lines, by, at, source, signature }] }   pending, oldest first
    POST /retrace/po-request/claim { id, by }   → { request: { id, kind, po, lines } }   the one a person picked, theirs for CLAIM_MIN
    POST /retrace/po-request { id, po?, error?, lines? }   → { ok }   done (po set) or failed (error); a made PO goes in po_drafts
    POST /retrace/po-draft { po, source }   → { ok }   a draft the browser made itself (the Top-up card)
*/
import { json, fail, readJson, clean } from './http.js';

export const MAX_LINES = 80, MAX_QTY = 50, EXPIRE_MIN = 120, CLAIM_MIN = 5, KEEP_SHOWN = 20;
const ITEM_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,24}$/, PO_RE = /^[A-Z]{2,8}\d{4,14}$/;
const iso = (ms) => new Date(ms).toISOString();
const bad = (message) => Object.assign(new Error(message), { status: 400 });

// [{ item, qty }] checked: item numbers, whole quantities (0 only when `zero`), each item once.
export function cleanLines(v, { zero = false } = {}) {
  if (!Array.isArray(v) || !v.length) throw bad('lines: a list of { item, qty }');
  if (v.length > MAX_LINES) throw bad('at most ' + MAX_LINES + ' lines');
  const seen = new Set(), out = [];
  for (const x of v) {
    const item = x && String(x.item ?? '').trim(), qty = x && Number(x.qty);
    if (!item || !ITEM_RE.test(item)) throw bad('bad item number: ' + String(item).slice(0, 30));
    if (!Number.isInteger(qty) || qty < (zero ? 0 : 1) || qty > MAX_QTY) throw bad('qty for ' + item + ' must be a whole number from ' + (zero ? 0 : 1) + ' to ' + MAX_QTY);
    if (seen.has(item)) throw bad(item + ' is listed twice');
    seen.add(item); out.push({ item, qty });
  }
  return out;
}

export const SOURCES = ['ai', 'admin'], SIGN_MAX = 60;

// A signature an AI agent gives: one line of plain text, 2 to SIGN_MAX characters.
export function cleanSignature(v) {
  const s = String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length < 2 || s.length > SIGN_MAX) throw bad('signature: your name and model, 2 to ' + SIGN_MAX + ' characters');
  return s;
}

const shown = (r) => ({ id: r.id, kind: r.kind, po: r.po || null, lines: JSON.parse(r.lines), by: r.by, at: r.at, source: r.source || 'ai', signature: r.signature || null, status: r.status, result: r.result ? JSON.parse(r.result) : null, done_at: r.done_at || null });

// Files a request. kind create: lines; kind edit: po (a draft Aethernet made at this store) and lines (qty 0 removes).
// source ai needs the agent's signature; admin (create only) has none.
export async function fileRequest(T, store, { kind, po, lines, source = 'ai', signature }, by, now = Date.now()) {
  if (kind !== 'create' && kind !== 'edit') throw bad('kind: create or edit');
  if (!SOURCES.includes(source)) throw bad('source: ai or admin');
  const sign = source === 'ai' ? cleanSignature(signature) : null;
  if (source === 'admin' && kind !== 'create') throw bad('the admin site only makes new orders');
  const ls = cleanLines(lines, { zero: kind === 'edit' });
  let p = null;
  if (kind === 'edit') {
    p = String(po || '').trim().toUpperCase();
    if (!PO_RE.test(p)) throw bad('po: a purchase order number');
    const own = await T.prepare('SELECT 1 FROM po_drafts WHERE store = ? AND po = ?').bind(store, p).first();
    if (!own) throw bad(p + ' was not made by Aethernet at ' + store + ', so it can\'t be edited here');
  }
  const r = await T.prepare('INSERT INTO po_requests (store, kind, po, lines, by, at, source, signature) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *')
    .bind(store, kind, p, JSON.stringify(ls), clean(by, 120) || null, iso(now), source, sign).first();
  return shown(r);
}

// The store's recent requests, newest first (pending ones past EXPIRE_MIN shown as expired).
export async function listRequests(T, store, now = Date.now()) {
  await expire(T, store, now);
  const r = await T.prepare('SELECT * FROM po_requests WHERE store = ? ORDER BY id DESC LIMIT ?').bind(store, KEEP_SHOWN).all();
  return r.results.map(shown);
}

const expire = (T, store, now) => T.prepare("UPDATE po_requests SET status = 'expired', done_at = ?3 WHERE store = ?1 AND status = 'pending' AND at < ?2")
  .bind(store, iso(now - EXPIRE_MIN * 60000), iso(now)).run();

// Pending requests, oldest first, for the store browser's AI order card: [{ id, kind, po, lines, by, at }]
export async function pending(T, store, now = Date.now()) {
  await expire(T, store, now);
  await T.prepare("UPDATE po_requests SET status = 'pending', claimed_until = NULL WHERE store = ? AND status = 'working' AND claimed_until < ?").bind(store, iso(now)).run();
  const r = await T.prepare("SELECT * FROM po_requests WHERE store = ? AND status = 'pending' ORDER BY id").bind(store).all();
  return r.results.map((x) => ({ id: x.id, kind: x.kind, po: x.po || null, lines: JSON.parse(x.lines), by: x.by, at: x.at, source: x.source || 'ai', signature: x.signature || null }));
}

// A person in Portal picked this request: it's theirs for CLAIM_MIN (a claim that runs out goes back to pending).
export async function claim(T, store, id, by, now = Date.now()) {
  if (!Number.isInteger(id)) throw bad('id');
  await expire(T, store, now);
  const r = await T.prepare(`UPDATE po_requests SET status = 'working', claimed_until = ?3, claimed_by = ?4
      WHERE id = ?2 AND store = ?1 AND (status = 'pending' OR (status = 'working' AND claimed_until < ?5)) RETURNING *`)
    .bind(store, id, iso(now + CLAIM_MIN * 60000), clean(by, 60) || null, iso(now)).first();
  if (!r) throw bad('that request is gone or being filed');
  return { id: r.id, kind: r.kind, po: r.po || null, lines: JSON.parse(r.lines), source: r.source || 'ai', signature: r.signature || null };
}

export async function finish(T, store, b, now = Date.now()) {
  const id = Number(b && b.id);
  if (!Number.isInteger(id)) throw bad('id');
  const r = await T.prepare("SELECT * FROM po_requests WHERE id = ? AND store = ? AND status = 'working'").bind(id, store).first();
  if (!r) throw bad('no such request in progress');
  const po = b.po ? String(b.po).trim().toUpperCase() : null, error = clean(b.error, 300) || null;
  if (po && !PO_RE.test(po)) throw bad('po');
  if (!po && !error) throw bad('po or error');
  const result = { po: po || r.po || null, error, lines: Array.isArray(b.lines) ? b.lines.slice(0, MAX_LINES).map((x) => ({ item: clean(String(x && x.item), 30), qty: Number(x && x.qty) || 0, asked: Number(x && x.asked) || 0 })) : null };
  const stmts = [T.prepare('UPDATE po_requests SET status = ?, result = ?, done_at = ?, claimed_until = NULL WHERE id = ?').bind(error ? 'failed' : 'done', JSON.stringify(result), iso(now), id)];
  if (!error && r.kind === 'create' && po) stmts.push(draftStmt(T, store, po, 'request', id, now));
  await T.batch(stmts);
  return { ok: true };
}

const draftStmt = (T, store, po, source, request, now) => T.prepare('INSERT INTO po_drafts (store, po, source, request, made_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (store, po) DO NOTHING')
  .bind(store, po, source, request, iso(now));

export async function poDraftRoutes(req, T, store, path) {
  const run = async () => {
    if (req.method === 'GET' && path === '/retrace/po-requests') return json({ requests: await pending(T, store) });
    if (req.method === 'POST' && path === '/retrace/po-request/claim') { const b = await readJson(req, 2000); return json({ request: await claim(T, store, Number(b && b.id), b && b.by) }); }
    if (req.method === 'POST' && path === '/retrace/po-request') return json(await finish(T, store, await readJson(req, 20000)));
    if (req.method === 'POST' && path === '/retrace/po-draft') {
      const b = await readJson(req, 2000), po = String((b && b.po) || '').trim().toUpperCase();
      if (!PO_RE.test(po)) throw bad('po');
      await draftStmt(T, store, po, clean(b.source, 20) || 'topup', null, Date.now()).run();
      return json({ ok: true });
    }
    return null;
  };
  try { return await run(); } catch (e) { if (e && e.status === 400) return fail(400, e.message); throw e; }
}
