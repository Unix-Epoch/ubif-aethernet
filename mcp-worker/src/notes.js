/*
  Work order notes for the connector (phase 2).

  Notes live only in the sealed snapshot of a work order (tracker snapshots.sealed, opened with the store's private key). The connector
  opens them the way a Linkpearl phone does: it is a tracker "connected program" (agents row, agent_kind 'ai') with its own P-256 key.
  Its private key is the Worker secret AI_KEY (pkcs8, base64url; scripts/new-key.mjs makes one). The agents row is written here on first
  use, waiting for approval; approving it on the admin site (Work orders → Connected programs → AI connector → Approve…) seals each chosen
  store key to the connector's public key (agent_keys). Removing it there cuts notes off at once: the store key is read from agent_keys
  on every call, never kept past it.

  Who: notes need "Can open sealed customer details" on the admin site's people list (who.details; developers always have it), and the
  store must be both visible to the person and approved for the connector.
  What leaves: each note's text, time, author and tag, with IMEIs, serial numbers and card-like numbers masked (mask()). Names and phone
  numbers are kept. Nothing else from the sealed snapshot (customer record, audit trail, cart) is read out.
  Search: over the masked text of the latest snapshot of each work order seen in the last `months` months, SCAN_MAX work orders a call,
  newest first, with a cursor. A query with 7 or more digits is refused, so notes can't be used to look a customer up by phone.
*/
import { openBytes, openJson, importPrivate, unb64u, aad } from '../../tracker-worker/src/crypto.js';

export const AGENT_NAME = 'AI connector';
const SCAN_MAX = 500, BATCH = 100, MATCH_MAX = 25, SEEN_MIN = 15;
const te = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha256hex = async (s) => hex(await crypto.subtle.digest('SHA-256', te.encode(s)));
const err = (status, message) => Object.assign(new Error(message), { status });

// ---------------------------------------------------------------- the connector's own key
let mine = null; // { secret, id, publicJwk, privateKey }
export async function connectorKey(env) {
  if (!env.AI_KEY) return null;
  if (mine && mine.secret === env.AI_KEY) return mine;
  let k;
  try { k = await crypto.subtle.importKey('pkcs8', unb64u(String(env.AI_KEY).trim()), { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']); }
  catch (_) { throw err(500, 'AI_KEY is not a P-256 private key'); }
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', k);
  const publicJwk = { kty, crv, x, y };
  const id = (await sha256hex(JSON.stringify(publicJwk))).slice(0, 32);
  mine = { secret: env.AI_KEY, id, publicJwk, privateKey: await importPrivate(await crypto.subtle.exportKey('pkcs8', k)) };
  return mine;
}
// The code the admin site shows for a connected program (same as tracker-worker/src/index.js `fingerprint`).
export const fingerprint = async (k) => (await sha256hex(JSON.stringify({ crv: k.crv, kty: k.kty, x: k.x, y: k.y }))).slice(0, 16).toUpperCase().match(/.{4}/g).join('-');

// The connector's agents row: written waiting for approval if missing. Its token is random and thrown away, so the agent API
// (/v1/agents/…) can never be used with it.
async function agentOf(env, key) {
  const T = env.TR, now = new Date().toISOString();
  let a = await T.prepare('SELECT status, stores, last_seen_at FROM agents WHERE id = ?').bind(key.id).first();
  if (!a) {
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    await T.batch([
      T.prepare("INSERT OR IGNORE INTO agents (id, name, public_jwk, token_hash, status, stores, created_at) VALUES (?, ?, ?, ?, 'pending', '[]', ?)").bind(key.id, AGENT_NAME, JSON.stringify(key.publicJwk), await sha256hex(token), now),
      T.prepare("INSERT OR IGNORE INTO agent_kind (agent_id, kind, created_at) VALUES (?, 'ai', ?)").bind(key.id, now),
    ]);
    a = { status: 'pending', stores: '[]', last_seen_at: null };
  }
  if (!a.last_seen_at || Date.now() - Date.parse(a.last_seen_at) > SEEN_MIN * 60000) await T.prepare('UPDATE agents SET last_seen_at = ? WHERE id = ?').bind(now, key.id).run();
  return { active: a.status === 'active', stores: JSON.parse(a.stores || '[]').map(Number) };
}

// The store's private key, opened for this call only.
async function storeKey(env, store) {
  const key = await connectorKey(env);
  if (!key) throw err(400, 'Notes are not set up on this connector yet.');
  const a = await agentOf(env, key);
  const approve = 'On the admin site, open Work orders → Connected programs and approve "' + AGENT_NAME + '" (code ' + await fingerprint(key.publicJwk) + ') for store ' + store + '.';
  if (!a.active || !a.stores.includes(store)) throw err(403, (a.active ? 'The AI connector is not approved for store ' + store + '. ' : 'The AI connector is waiting for approval. ') + approve);
  const row = await env.TR.prepare('SELECT wrapped FROM agent_keys WHERE agent_id = ? AND store = ?').bind(key.id, store).first();
  if (!row) throw err(403, 'The AI connector has no key for store ' + store + '. ' + approve);
  try { return await importPrivate(await openBytes(row.wrapped, key.privateKey, 'agentkey|' + key.id + '|' + store)); }
  catch (_) { throw err(403, 'The AI connector\'s key for store ' + store + ' does not open. Approve it again. ' + approve); }
}

// ---------------------------------------------------------------- masking
const luhn = (d) => { let s = 0; for (let i = 0; i < d.length; i++) { let n = +d[d.length - 1 - i]; if (i % 2) { n *= 2; if (n > 9) n -= 9; } s += n; } return s % 10 === 0; };
// IMEIs (15 digits, with or without spaces/dashes), card-like numbers (13–19 digits), any other run of 11+ digits except a
// phone number with its country code (1 + 10 digits) and a Retrace label (176255-0000514371), and serial numbers: an all-caps 8–20 character code with 2+ letters and 2+ digits,
// or any 5+ character code right after "S/N", "SN" or "serial". IMEIs and serials keep their last 4, other numbers keep nothing.
export function mask(text) {
  let s = String(text || '');
  s = s.replace(/((?:serial(?:\s*(?:number|no\.?|#))?|s\/n|\bsn)\s*[:#]?\s*)([A-Za-z0-9]{5,24})\b/gi, (m, pre, code) => pre + '[serial …' + code.slice(-4) + ']');
  s = s.replace(/\b\d(?:[ -]?\d){10,22}\b/g, (m) => {
    const d = m.replace(/\D/g, '');
    if ((d.length === 11 && d[0] === '1') || /^\d{4,7}-\d{10}$/.test(m)) return m; // phone with country code; Retrace label (item-number)
    if (d.length === 15) return '[IMEI …' + d.slice(-4) + ']';
    if (d.length >= 13 && d.length <= 19 && luhn(d)) return '[card]';
    return '[number]';
  });
  s = s.replace(/\b(?=[A-Z0-9]{8,20}\b)(?=(?:[0-9]*[A-Z]){2})(?=(?:[A-Z]*[0-9]){2})[A-Z0-9]{8,20}\b/g, (m) => '[serial …' + m.slice(-4) + ']');
  return s;
}

// ---------------------------------------------------------------- reading
const noteOut = (n) => ({
  at: n.createdAt || null,
  by: (n.UserDatum ? [n.UserDatum.givenName, n.UserDatum.familyName].filter(Boolean).join(' ') : '') || n.createdBy || null,
  tag: n.noteTag || null,
  text: mask(n.noteText),
});
const notesIn = (d) => ((d && d.notes && Array.isArray(d.notes.notes)) ? d.notes.notes : []);

export async function workOrderNotes(env, store, wo) {
  const k = await storeKey(env, store);
  const s = await env.TR.prepare('SELECT fetched_at, sealed FROM snapshots WHERE store = ? AND wo = ? AND sealed IS NOT NULL ORDER BY id DESC LIMIT 1').bind(store, wo).first();
  if (!s) return { store, wo, fetchedAt: null, total: 0, notes: [], note: 'No saved detail for this work order yet.' };
  let d;
  try { d = await openJson(s.sealed, k, aad.snapshot(store, wo)); } catch (_) { throw err(500, 'This work order\'s saved detail does not open.'); }
  const notes = notesIn(d);
  return { store, wo, fetchedAt: s.fetched_at, total: Number.isInteger(d.notes && d.notes.total) ? d.notes.total : notes.length, notes: notes.map(noteOut) };
}

export async function searchNotes(env, store, q, months = 6, before = null) {
  q = String(q || '').trim();
  if (q.length < 3) throw err(400, 'Search for at least 3 characters.');
  if ((q.match(/\d/g) || []).length >= 7) throw err(400, 'Notes search does not take phone numbers or other long numbers.');
  const k = await storeKey(env, store), needle = q.toLowerCase();
  const since = new Date(Date.now() - Math.min(Math.max(months, 1), 6) * 31 * 86400000).toISOString();
  const matches = []; let scanned = 0, last = before, done = false;
  while (scanned < SCAN_MAX && matches.length < MATCH_MAX) {
    const rows = (await env.TR.prepare(`SELECT s.id, s.wo, s.fetched_at, s.sealed FROM snapshots s
      WHERE s.store = ? AND s.sealed IS NOT NULL AND s.fetched_at >= ? AND (? IS NULL OR s.id < ?)
        AND s.id = (SELECT MAX(id) FROM snapshots x WHERE x.store = s.store AND x.wo = s.wo)
      ORDER BY s.id DESC LIMIT ?`).bind(store, since, last, last, BATCH).all()).results;
    if (!rows.length) { done = true; break; }
    let used = 0;
    for (const r of rows) {
      scanned++; used++; last = r.id;
      let d; try { d = await openJson(r.sealed, k, aad.snapshot(store, r.wo)); } catch (_) { continue; }
      const hits = [];
      for (const n of notesIn(d)) {
        const t = mask(n.noteText), i = t.toLowerCase().indexOf(needle);
        if (i < 0) continue;
        const a = Math.max(0, i - 80), b = Math.min(t.length, i + needle.length + 80);
        hits.push(Object.assign(noteOut(n), { text: (a ? '…' : '') + t.slice(a, b) + (b < t.length ? '…' : '') }));
      }
      if (hits.length) matches.push({ wo: r.wo, fetchedAt: r.fetched_at, notes: hits.slice(0, 5), more: Math.max(0, hits.length - 5) });
      if (matches.length >= MATCH_MAX || scanned >= SCAN_MAX) break;
    }
    if (used === rows.length && rows.length < BATCH) { done = true; break; }
  }
  return { store, q, months, scanned, count: matches.length, matches, next: done ? null : last };
}
