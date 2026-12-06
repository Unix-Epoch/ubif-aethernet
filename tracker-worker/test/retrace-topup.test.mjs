// Retrace top-up (Dec 5, 2026; src/retrace-topup.js): the plan's rules on plain facts, then GET /retrace/topup on local D1. Invented data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup, OWNER } from './mobile-helpers.mjs';
import { plan, stock, poLines, DAYS } from '../src/retrace-topup.js';

const NOW = Date.parse('2026-12-05T20:00:00.000Z');
const ago = (d) => new Date(NOW - d * 86400000).toISOString();
const qty = (available, reserved = 0, inTransit = 0) => ({ 914: { onHand: available + reserved, available, reserved, inTransit }, '914Q': { available: 9 } });
const line = (o) => Object.assign({ id: 'PO1', at: ago(1), status: 'Backorder', pool: 'Default', item: 'A', ordered: 0, received: 0, cancelled: 0, price: 0 }, o);
const run = (items, use, lines = [], reserved = {}) => plan({ items, use: new Map(Object.entries(use)), lines, reserved: new Map(Object.entries(reserved)), now: NOW });

await test('stock leaves quarantine out', () => {
  assert.deepEqual(stock(JSON.stringify(qty(2, 1, 3))), { available: 2, reserved: 1, inTransit: 3 });
  assert.deepEqual(stock(null), { available: 0, reserved: 0, inTransit: 0 });
});

await test('target from the higher of 28 and 56 day use, net of stock', () => {
  // 10 in 28 days (0.357/day) vs 27 in 56 (0.482/day): 0.482 x 14 = 6.75 → 7; 2 available → 5
  const [a] = run([{ item: 'A', name: 'Screen', qty: qty(2) }], { A: { u28: 10, u56: 27 } });
  assert.equal(a.target, 7); assert.equal(a.qty, 5); assert.equal(a.skip, null);
  assert.equal(DAYS, 14);
});

await test('rare parts are left alone', () => {
  assert.deepEqual(run([{ item: 'A', qty: qty(0) }], { A: { u28: 1, u56: 2 } }), [], 'under 3 uses in 56 days');
});

await test('on order, unmerged auto-orders and reservations Portal will replace count as position', () => {
  const items = [{ item: 'A', qty: qty(2, 3, 1) }], use = { A: { u28: 10, u56: 27 } };
  // open Default line 2 of 3 outstanding (1 received); JIT and old lines don't count; inTransit 1 is lower
  const lines = [line({ ordered: 3, received: 1 }), line({ pool: 'JIT', ordered: 4 }), line({ at: ago(30), ordered: 5 }), line({ status: 'Received', ordered: 2 })];
  assert.equal(run(items, use, lines)[0].onOrder, 2);
  assert.equal(run(items, use, lines)[0].qty, 3);
  // an AUTO-ORDER not merged yet adds; a merged (Canceled) one doesn't
  const auto = [line({ pool: 'AUTO-ORDER', ordered: 1, at: ago(1) }), line({ pool: 'AUTO-ORDER', status: 'Canceled', ordered: 4, cancelled: 4, at: ago(1.5) })];
  assert.equal(run(items, use, auto)[0].onOrder, 1 + 1, 'pending 1 + inTransit 1');
  // 3 reserved in the last 2 days, auto-orders in that time asked 5 → nothing left to replace
  assert.equal(run(items, use, auto, { A: 3 })[0].replacing, 0);
  assert.equal(run(items, use, [], { A: 3 })[0].replacing, 3);
  assert.equal(run(items, use, [], { A: 3 })[0].qty, 7 - 2 - 1 - 3);
  assert.deepEqual(run([{ item: 'A', qty: qty(7) }], use), [], 'covered');
});

await test('not filled and JIT are listed but skipped, after the orders', () => {
  const items = [{ item: 'N', qty: qty(0) }, { item: 'J', qty: qty(0) }, { item: 'K', qty: qty(0) }];
  const use = { N: { u28: 2, u56: 3 }, J: { u28: 2, u56: 3 }, K: { u28: 3, u56: 6 } };
  const lines = [line({ item: 'N', pool: 'AUTO-ORDER', status: 'Canceled', ordered: 1, cancelled: 1, at: ago(10) }), line({ item: 'N', pool: 'AUTO-ORDER', status: 'Canceled', ordered: 1, cancelled: 1, at: ago(20) }),
    line({ item: 'J', ordered: 1, received: 1, price: 600, at: ago(40), status: 'Received' }), line({ item: 'K', price: 3, ordered: 1, received: 1, status: 'Received', at: ago(40) })];
  const out = run(items, use, lines);
  assert.deepEqual(out.map((x) => [x.item, x.skip]), [['K', null], ['J', 'jit'], ['N', 'not_filled']]);
  assert.equal(out.find((x) => x.item === 'J').price, 600);
});

await test('poLines reads docs', () => {
  const ls = poLines([{ id: 'P', status: 'Backorder', at: ago(1), data: JSON.stringify({ info: { pool: 'JIT' }, lines: [{ item: 7, ordered: 2 }, {}] }) }]);
  assert.deepEqual(ls.map((l) => [l.item, l.pool, l.ordered]), [['7', 'JIT', 2]]);
});

const T = await setup('.wrangler-test-retrace-topup');
await test('GET /retrace/topup', async () => {
  const { env, call } = T, at = new Date().toISOString(), d = (n) => new Date(Date.now() - n * 86400000).toISOString();
  const s = [
    ["INSERT INTO inv_items (store, item, name, category, qty, first_seen, last_seen) VALUES (914, '100001', 'Screen', 'Mobility', ?, ?, ?)", JSON.stringify(qty(1)), at, at],
    ["INSERT INTO inv_items (store, item, name, category, qty, first_seen, last_seen) VALUES (914, '100002', 'MS screen', 'Mobility', ?, ?, ?)", JSON.stringify(qty(0)), at, at],
    ["INSERT INTO inv_items (store, item, name, category, qty, first_seen, last_seen) VALUES (914, '100003', 'Case', 'Accessories', ?, ?, ?)", JSON.stringify(qty(0)), at, at],
    ["INSERT INTO inv_items (store, item, name, category, qty, first_seen, last_seen) VALUES (914, '100004', 'Unmarked', 'Mobility', ?, ?, ?)", JSON.stringify(qty(0)), at, at],
    ["INSERT INTO inv_item_source (item, auto) VALUES ('100001', 'distro')"], ["INSERT INTO inv_item_source (item, auto) VALUES ('100002', 'ms')"],
  ];
  let k = 0;
  for (const item of ['100001', '100002', '100003']) for (let i = 0; i < 6; i++) s.push(["INSERT INTO inv_movements (store, label, item, at, kind, source, key, recorded_at) VALUES (914, ?, ?, ?, 'used', 'history', ?, ?)", item + '-' + i, item, d(i * 4 + 1), 'k' + k++, at]);
  for (let i = 0; i < 20; i++) s.push(["INSERT INTO inv_movements (store, label, item, at, kind, source, key, recorded_at) VALUES (914, ?, '100001', ?, 'sold', 'snapshot', ?, ?)", 'old-' + i, d(5), 'k' + k++, at]);
  await env.TR.batch(s.map(([q, ...b]) => env.TR.prepare(q).bind(...b)));
  const r = await call('GET', '/v1/914/tracker/retrace/topup');
  assert.equal(r.status, 200, JSON.stringify(r.j));
  assert.equal(r.j.paused, 1, 'the unmarked Mobility item');
  // 6 in 28 days, snapshot rows left out: 6/28 x 14 = 3, 1 available → 2. MS and Accessories items never listed.
  assert.deepEqual(r.j.lines.map((x) => [x.item, x.qty, x.used28]), [['100001', 2, 6]]);
  assert.equal((await call('POST', '/v1/914/tracker/retrace/topup')).status, 404);
});
await test("admin site: the plan, and the owner's Send to Portal (an Admin Order request, nothing in Portal yet)", async () => {
  const { env, admin } = T, VIEW = 'viewer@x.com';
  await env.TR.prepare("INSERT INTO people (email, name, scope, stores, pages, details, added_at) VALUES (?, 'Viewer', 'stores', '[914]', '[\"retrace\"]', 0, ?)").bind(VIEW, new Date().toISOString()).run();
  let r = await admin(OWNER, 'GET', '/retrace/topup/914');
  assert.equal(r.status, 200, JSON.stringify(r.j));
  assert.deepEqual(r.j.plan.lines.map((x) => x.item), ['100001']); assert.equal(r.j.send, true); assert.deepEqual(r.j.requests, []);
  r = await admin(VIEW, 'GET', '/retrace/topup/914');
  assert.equal(r.status, 200); assert.equal(r.j.send, false, 'only the owner sends');
  assert.equal((await admin(VIEW, 'POST', '/retrace/topup/914/send', { lines: [{ item: '100001', qty: 2 }] })).status, 403);
  assert.equal((await admin(OWNER, 'POST', '/retrace/topup/914/send', { lines: [] })).status, 400);
  r = await admin(OWNER, 'POST', '/retrace/topup/914/send', { lines: [{ item: '100001', qty: 2 }] });
  assert.equal(r.status, 200, JSON.stringify(r.j));
  assert.equal(r.j.request.source, 'admin'); assert.equal(r.j.request.signature, null); assert.equal(r.j.request.status, 'pending');
  assert.deepEqual(r.j.requests.map((x) => x.id), [r.j.request.id]);
  const q = (await T.call('GET', '/v1/914/tracker/retrace/po-requests')).j.requests;
  assert.deepEqual(q.map((x) => [x.source, x.signature]), [['admin', null]], 'the store browser sees an Admin Order');
  assert.equal((await admin(OWNER, 'GET', '/retrace/topup/326')).status, 200, 'the owner sees every store');
  assert.equal((await admin(VIEW, 'GET', '/retrace/topup/326')).status, 403);
});
await T.dispose();
