// Lay of the Land (src/60-count-check.js): Scan with phone. What goes to the phone (counts.land, counts.result, counts.end), and how
// a phone's scan is announced to Portal (its "scanDetected" event, AE.portal 'scan') and answered from the next update. Linkshell is a stand-in; Portal's count reads
// are stubbed with the keys the shard already reads in production. Fake data only.
// node test-client/count-scan.mjs
import strict from 'assert/strict';
import { load } from './harness.mjs';

const plain = (x) => JSON.parse(JSON.stringify(x));
const assert = Object.assign((...a) => strict(...a), strict, { deepEqual: (a, b, m) => strict.deepEqual(plain(a), plain(b), m) });
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok', name); };

const COUNT = 'UBF-000001';
const LINES = [
  { ItemId: '100001', ItemName: 'Test Screen A', ItemGroup: 'Screens', SerialNumbers: ['S1', 'S2', 'S3'] },
  { ItemId: '100002', ItemName: 'Test Battery B', ItemGroup: 'Batteries', SerialNumbers: ['B1', 'B2'] },
];

// Portal as the shard reads it: the expected list, scanned quantities per item, and each item's scanned serials.
function portal() {
  const scanned = new Map([['100001', ['S1']], ['100002', ['B1', 'B2']]]); // S1 counted; B fully counted
  const odd = new Map(); // bucket → serials
  const p = {
    scanned, odd,
    scan(code) { // what Portal would do with a scan: an expected serial (bare or <item>-<serial>) counts, else a bucket
      for (const l of LINES) {
        const s = l.SerialNumbers.find((x) => code === x || code === l.ItemId + '-' + x);
        if (!s) continue;
        const got = scanned.get(l.ItemId) || [];
        if (got.includes(s)) { odd.set('duplicate', [...(odd.get('duplicate') || []), s]); return; }
        scanned.set(l.ItemId, [...got, s]); return;
      }
      odd.set('unknownitem', [...(odd.get('unknownitem') || []), code]);
    },
    fetch(url) {
      const path = url.replace(/^https?:\/\/[^/]+/, '');
      if (path.startsWith('/api/boh/counts/expectedSerials')) return { status: 200, body: { Lines: LINES, TotalExpected: 5 } };
      const m = path.match(/^\/api\/boh\/counts\/[^/]+\/(item|([^/]+)\/serial)$/);
      if (!m) return { status: 404, body: {} };
      if (m[1] === 'item') {
        return { status: 200, body: { ScannedItemInformation: [
          ...[...scanned].map(([ItemId, l]) => ({ ItemId, ScannedQuantity: l.length })),
          ...[...odd].map(([ItemId, l]) => ({ ItemId, ScannedQuantity: l.length })),
        ] } };
      }
      const id = decodeURIComponent(m[2]);
      const list = scanned.get(id) || odd.get(id) || [];
      return { status: 200, body: { ScannedSerialNumbers: list.map((SerialNumber) => ({ SerialNumber, ScannedBy: 'Tech', ScannedDateTime: '2026-12-01T12:00:00Z' })) } };
    },
  };
  return p;
}

// A linked phone (AE.linkshell's surface, as src/67-linkshell.js lists it) that records what was sent.
function linkshell() {
  const handlers = {}, sent = [], states = [];
  const L = {
    peer: true, why: '', held: 0, sent, handlers,
    linked: () => ({ linkId: 'L', store: 900, phoneName: 'Phone' }),
    state: () => ({ linked: true, online: true, peer: L.peer }),
    on: (kind, fn) => { handlers[kind] = fn; },
    onState: (fn) => { states.push(fn); return () => {}; },
    send: (kind, body, o) => { sent.push({ kind, body: plain(body), wake: !!(o && o.wake) }); return 'id' + sent.length; },
    sendParts: (kind, base, rows, o) => { const body = Object.assign({}, typeof base === 'function' ? base(0) : base, { part: 0, parts: 1, items: rows }); return [L.send(kind, body, { wake: o && o.wake })]; },
    paused: async () => L.why,
    hold: () => { L.held++; return () => { L.held--; }; },
    wake() {},
    setPeer(v) { L.peer = v; for (const fn of states) fn(L.state()); },
  };
  return L;
}

// Portal's scanner detection: each announced scan goes to Portal (unless the bridge isn't there).
function announcer(p, down) {
  const box = { typed: [] };
  box.fn = (code) => { if (down) return { error: 'no answer' }; box.typed.push(code); p.scan(code); return { ok: true }; };
  return box;
}

async function setup(opts = {}) {
  const p = portal();
  const env = load(['00-core.js', '60-count-check.js'], { timers: 'fake', pathname: opts.pathname || '/boh/inventory/counts/' + COUNT + '/edit', fetch: (url) => p.fetch(url) });
  const L = linkshell();
  env.AE.linkshell = L;
  const s = env.AE.shards.find((x) => x.id === 'countCheck');
  s.run();
  const T = s._test;
  const box = announcer(p, opts.noBridge);
  T.phone.announce = box.fn;
  await T.load(COUNT);
  await env.settle();
  assert.equal(T.state().status, 'ready', 'loaded');
  return { env, p, L, T, box, scan: async (code, run) => { const done = L.handlers['counts.scan']({ run: run || T.phone.run, code }); await env.advance(1600); await done; } };
}
const kinds = (L, k) => L.sent.filter((m) => m.kind === k);
const results = (L) => kinds(L, 'counts.result').map((m) => m.body);

await test('Scan with phone sends Lay of the Land: every expected serial by item, which are counted, the totals, a wake', async () => {
  const { L, T } = await setup();
  T.phoneStart();
  assert.ok(T.phone.run);
  assert.equal(L.held, 1);
  const [land] = kinds(L, 'counts.land');
  assert.equal(land.wake, true);
  assert.equal(land.body.count, COUNT);
  assert.equal(land.body.store, '900');
  assert.deepEqual(land.body.stats, [5, 3, 2, 0]);
  assert.deepEqual(land.body.odd, []);
  assert.deepEqual(land.body.items, [['100001', 'Test Screen A', 'Screens', ['S1', 'S2', 'S3'], '100', ''], ['100002', 'Test Battery B', 'Batteries', ['B1', 'B2'], '11', '']]);
});

await test('the device an item is for is read from its name, for sorting by device on the PC and the phone', async () => {
  const { T } = await setup();
  const cases = [
    ['iPhone 13 Pro Max Glass/LCD, Test', 'iPhone 13 Pro Max'],
    ['iPhone 6s Plus Back Camera (Non-OEM)', 'iPhone 6s Plus'],
    ['iPhone SE22 Battery, Test', 'iPhone SE 2022'],
    ['iPhone 16e Battery', 'iPhone 16e'],
    ['iPhone XS Max Charging Port Flex', 'iPhone XS Max'],
    ['iPhone Air Back Glass, Test', 'iPhone Air'],
    ['Samsung Galaxy S25 Ultra Ultra Wide Rear Camera, 50MP, Test', 'Galaxy S25 Ultra'],
    ['Samsung Galaxy S20 FE Ultra Wide Rear Camera, 12MP', 'Galaxy S20 FE'],
    ['Samsung Galaxy S21 5G Glass/LCD, Test', 'Galaxy S21'],
    ['Samsung Galaxy A37 5G Glass/LCD, Test', 'Galaxy A37 5G'],
    ['Samsung Galaxy Fold 7 Inner Glass/LCD, Test', 'Galaxy Z Fold 7'],
    ['Samsung Galaxy Z Flip 7 FE Inner Glass/LCD, Test', 'Galaxy Z Flip 7 FE'],
    ['Samsung Galaxy Fold AOD Suction Pad 1', 'Galaxy Fold'],
    ['Samsung Galaxy Note 20 Ultra SUB PBA', 'Galaxy Note 20 Ultra'],
    ['Google Pixel 9 Pro XL Glass/LCD, Test', 'Pixel 9 Pro XL'],
    ['GOOGLE PIXEL 7 PRO BACK COVER,TEST', 'Pixel 7 Pro'],
    ['Google Pixel 9a Glass/LCD', 'Pixel 9a'],
    ['iPad Mini 2/3 Battery', 'iPad Mini 2/3'],
    ['iPad Pro 11 Charging Port Flex', 'iPad Pro 11'],
    ['Test Case For Google Pixel 5 - Black', 'Pixel 5'],
    ['Nintendo Switch Charging port', 'Nintendo Switch'],
    ['Samsung 21G Needle, Test', ''],
    ['Generic - Other Laptop Screen/Display', ''],
    ['Test Screen A', ''],
  ];
  for (const [name, device] of cases) assert.equal(T.deviceOf(name), device, name);
});

await test("a scan is announced to Portal and answered counted, with its item, once the update shows it", async () => {
  const { env, L, T, box, scan } = await setup();
  T.phoneStart();
  await scan('S2');
  assert.deepEqual(box.typed, ['S2']);
  await env.advance(5000); // the 4 s re-read
  assert.deepEqual(results(L), [{ run: T.phone.run, code: 'S2', state: 'counted', itemId: '100001' }]);
  const last = kinds(L, 'counts.land').pop();
  assert.equal(last.body.items[0][4], '110', 'the new Lay of the Land went to the phone');
  assert.equal(last.wake, false);
});

await test('a label with the item number in front matches its serial', async () => {
  const { env, L, T, scan } = await setup();
  T.phoneStart();
  await scan('100001-S3');
  await env.advance(5000);
  assert.deepEqual(results(L).map((r) => [r.code, r.state, r.itemId]), [['100001-S3', 'counted', '100001']]);
  assert.equal(T.same('100001-S3', 's3'), true);
  assert.equal(T.same('S3', 'S33'), false);
});

await test("a scan Portal files under a bucket is unexpected, with the bucket; a counted serial again is a duplicate", async () => {
  const { env, L, T, scan } = await setup();
  T.phoneStart();
  await scan('ZZ9');
  await scan('S1');
  await env.advance(5000);
  assert.deepEqual(results(L).map((r) => [r.code, r.state, r.bucket]), [['ZZ9', 'unexpected', 'unknownitem'], ['S1', 'unexpected', 'duplicate']]);
  assert.deepEqual(kinds(L, 'counts.land').pop().body.odd, [['S1', 'duplicate'], ['ZZ9', 'unknownitem']]);
});

await test("nothing announced, and the phone told why: paused, no bridge, the count's review page", async () => {
  {
    const { L, T, box, scan } = await setup();
    T.phoneStart(); L.why = 'Aethernet is paused on the PC';
    await scan('S2');
    assert.deepEqual(box.typed, []);
    assert.deepEqual(results(L).map((r) => [r.state, r.message]), [['failed', 'Aethernet is paused on the PC']]);
  }
  {
    const { L, T, scan } = await setup({ noBridge: true });
    T.phoneStart();
    await scan('S2');
    assert.deepEqual(results(L).map((r) => [r.state, r.message]), [['failed', "Portal didn't take it"]]);
    assert.deepEqual(T.phone.pending, []);
  }
  {
    const { L, T, box, scan } = await setup({ pathname: '/boh/inventory/counts/' + COUNT + '/review' });
    T.phoneStart();
    await scan('S2');
    assert.deepEqual(box.typed, []);
    assert.deepEqual(results(L).map((r) => [r.state, r.message]), [['failed', "The count isn't open for scanning"]]);
  }
});

await test("a scan Portal never saved fails after 12 s; another run's scan is ignored", async () => {
  const { env, p, L, T, box, scan } = await setup();
  T.phoneStart();
  p.scan = () => {}; // Portal ignores it
  await scan('S2');
  await scan('S3', 'other');
  assert.deepEqual(box.typed, ['S2']);
  await env.advance(3000);
  assert.deepEqual(results(L), []);
  await env.advance(8000);
  assert.deepEqual(results(L).map((r) => [r.code, r.state, r.message]), [['S2', 'failed', "Portal didn't save it"]]);
});

await test('Lay of the Land waits while the phone is away and goes once it is back; join sends it again', async () => {
  const { env, L, T, scan } = await setup();
  T.phoneStart();
  L.setPeer(false);
  const before = kinds(L, 'counts.land').length;
  await scan('S2');
  await env.advance(5000);
  assert.equal(kinds(L, 'counts.land').length, before, 'not sent to an away phone');
  L.setPeer(true);
  assert.equal(kinds(L, 'counts.land').length, before + 1);
  await L.handlers['counts.join']({ run: T.phone.run });
  assert.equal(kinds(L, 'counts.land').length, before + 2);
});

await test('Stop ends the run on the phone and lets the connection go', async () => {
  const { L, T } = await setup();
  T.phoneStart();
  const run = T.phone.run;
  T.phoneEnd();
  assert.deepEqual(kinds(L, 'counts.end').map((m) => m.body), [{ run }]);
  assert.equal(T.phone.run, null);
  assert.equal(L.held, 0);
});

console.log(`\n${n} passed`);
