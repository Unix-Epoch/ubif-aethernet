// Refresh (src/69-topup.js): the Portal calls a top-up draft and a draft edit make, that nothing but those can be written (never a
// confirm), and the AI connector's request loop. Fake data only. node test-client/topup.mjs
import fs from 'fs';
import vm from 'vm';
import assert from 'assert/strict';

function make({ drafts = ['UBFPO000900001'], cap = {} } = {}) {
  const calls = [], tracker = [], state = { lines: [], next: 1 };
  const AE = {
    api: async (method, path, body) => {
      calls.push({ method, path, body: body && JSON.parse(JSON.stringify(body)) });
      if (method === 'POST' && path === '/api/boh/purchase-orders/create') { state.lines = []; return { PurchaseOrderNumber: 'UBFPO000900001' }; }
      if (method === 'POST' && /\/multi$/.test(path)) { for (const l of body.itemLines) state.lines.push({ LineNumber: state.next++, ItemNumber: l.itemNumber, OrderedPurchaseQuantity: Math.min(l.quantity, cap[l.itemNumber] ?? 99), PurchasePrice: 10 }); return {}; }
      if (method === 'PATCH') { for (const u of body.lineUpdates) state.lines.find((l) => l.LineNumber === u.LineNumber).OrderedPurchaseQuantity = u.OrderedPurchaseQuantity; return {}; }
      if (method === 'DELETE') { const n = Number(path.split('/').pop()); state.lines = state.lines.filter((l) => l.LineNumber !== n); return {}; }
      if (method === 'POST' && path.startsWith('/api/boh/purchase-orders?')) return { value: drafts.map((p) => ({ PurchaseOrderNumber: p })) };
      if (method === 'GET') return { PurchaseOrderNumber: 'UBFPO000900001', PurchaseOrderLinesV2: JSON.parse(JSON.stringify(state.lines)) };
      throw new Error('unexpected ' + method + ' ' + path);
    },
    tracker: { configured: () => true, call: async (method, path, body) => { tracker.push({ method, path, body }); return tracker.answer ? tracker.answer(method, path) : {}; } },
  };
  const ctx = vm.createContext({ AE, console });
  vm.runInContext(fs.readFileSync(new URL('../src/69-topup.js', import.meta.url), 'utf8'), ctx);
  return { X: AE.topup, calls, tracker, state };
}
const writes = (calls) => calls.filter((c) => !(c.method === 'GET' || (c.method === 'POST' && c.path.startsWith('/api/boh/purchase-orders?'))));
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('ok  ', name); };

await t('a draft: create with Distro, lines in one call, read back what Portal took', async () => {
  const { X, calls } = make({ cap: { 100002: 1 } });
  const out = await X.makeDraft([{ item: '100001', qty: 2 }, { item: '100002', qty: 3 }]);
  const w = writes(calls);
  assert.equal(w.length, 2);
  assert.deepEqual(w[0], { method: 'POST', path: '/api/boh/purchase-orders/create', body: { vendor: '1' } });
  assert.equal(w[1].path, '/api/boh/purchase-order-lines/UBFPO000900001/multi');
  assert.deepEqual(w[1].body, { purchaseOrderNumber: 'UBFPO000900001', itemLines: [{ itemNumber: '100001', quantity: 2 }, { itemNumber: '100002', quantity: 3 }] });
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { po: 'UBFPO000900001', lines: [{ item: '100001', qty: 2, asked: 2 }, { item: '100002', qty: 1, asked: 3 }] }, 'Portal capped one line');
  assert.ok(!calls.some((c) => /confirm/i.test(c.path)));
});

await t('an edit: change, remove and add on a draft', async () => {
  const { X, calls, state } = make();
  await X.makeDraft([{ item: '100001', qty: 2 }, { item: '100002', qty: 3 }]);
  calls.length = 0;
  const out = await X.editDraft('UBFPO000900001', [{ item: '100001', qty: 5 }, { item: '100002', qty: 0 }, { item: '100003', qty: 1 }, { item: '100004', qty: 0 }]);
  const w = writes(calls);
  assert.deepEqual(w.map((c) => c.method), ['PATCH', 'DELETE', 'POST']);
  assert.deepEqual(w[0].body, { lineUpdates: [{ LineNumber: 1, OrderedPurchaseQuantity: 5, PurchasePrice: 10 }] });
  assert.equal(w[1].path, '/api/boh/purchase-order-lines/UBFPO000900001/2');
  assert.deepEqual(state.lines.map((l) => [l.ItemNumber, l.OrderedPurchaseQuantity]), [['100001', 5], ['100003', 1]]);
  assert.deepEqual(JSON.parse(JSON.stringify(out.lines)).map((l) => l.qty), [5, 0, 1, 0]);
});

await t('no edit once a PO is not a draft', async () => {
  const { X, calls } = make({ drafts: [] });
  await assert.rejects(X.editDraft('UBFPO000900001', [{ item: '100001', qty: 1 }]), /not a draft/);
  assert.equal(writes(calls).length, 0);
});

await t('write() refuses anything else, a confirm above all', async () => {
  const { X, calls } = make();
  assert.throws(() => X.write('POST', '/api/boh/purchase-orders/UBFPO000900001/confirm'), /refused/);
  assert.throws(() => X.write('DELETE', '/api/boh/purchase-orders/UBFPO000900001'), /refused/);
  assert.throws(() => X.write('POST', '/api/boh/purchase-orders/create-projection-order'), /refused/);
  assert.throws(() => X.write('GET', '/api/boh/purchase-order-lines/UBFPO1/multi'), /refused/);
  assert.equal(calls.length, 0);
});

await t('requests: made and reported; failures reported; nothing pending, nothing done', async () => {
  const { X, tracker, calls } = make();
  tracker.answer = (m, p) => (m === 'GET' ? { request: { id: 7, kind: 'create', po: null, lines: [{ item: '100001', qty: 1 }] } } : { ok: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await X.runRequest(914))), { id: 7, kind: 'create', po: 'UBFPO000900001' });
  assert.equal(tracker[0].path, '/v1/914/tracker/retrace/po-request?by=aethernet');
  assert.deepEqual(JSON.parse(JSON.stringify(tracker[1].body)), { id: 7, po: 'UBFPO000900001', lines: [{ item: '100001', qty: 1, asked: 1 }] });
  tracker.length = 0;
  tracker.answer = (m) => (m === 'GET' ? { request: { id: 8, kind: 'edit', po: 'UBFPO000999999', lines: [{ item: '100001', qty: 1 }] } } : { ok: true });
  const r = await X.runRequest(914);
  assert.match(r.error, /not a draft/);
  assert.deepEqual(JSON.parse(JSON.stringify(tracker[1].body)), { id: 8, error: 'UBFPO000999999 is not a draft' });
  tracker.answer = () => ({ request: null });
  calls.length = 0;
  assert.equal(await X.runRequest(914), null);
  assert.equal(calls.length, 0);
});

console.log(n + ' passed');
