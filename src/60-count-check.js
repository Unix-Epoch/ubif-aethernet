/*
  Lay of the Land (inventory count check) — on an inventory count's edit or
  review page (/boh/inventory/counts/<journalId>/edit|review), shows which
  expected serials haven't been scanned yet, and what was scanned that
  wasn't expected. Named for the Miner action that reveals what's hidden.

  Data (all GETs Portal's own count page uses):
    boh/counts/expectedSerials?journalId=…   every serial the count expects, by item
    boh/counts/<id>/item                     scanned quantity per item
    boh/counts/<id>/<itemId>/serial          the serials scanned for one item
  Portal files every scan that isn't an expected serial under three made-up
  items — "unknownitem", "invalidformat" and "duplicate" — so a real item's
  scans are always its own expected serials. That means only partially
  scanned items need their serial lists: an item with no scans is missing
  everything, and a fully scanned one is missing nothing. (Checked against a
  full serial-by-serial comparison on UBF-013049: identical, 408 missing.)

  Scan with phone (Linkshell, src/67-linkshell.js; shows only where a phone is linked): the count page has no scan box. Portal's
  scanner detection turns a handheld's keystrokes into a window "scanDetected" event (detail { scan }), and the count page
  listens for it (useListenScanDetected in Portal's boh bundle; read Dec 1, 2026), queues the scan and saves it with POST
  boh/counts/<id>/itemSerial. So each phone scan is announced the same way, from the page (AE.portal 'scan'), and Portal does
  the rest exactly as for a handheld; Aethernet never calls itemSerial itself (its body isn't captured). Portal wants the label
  as printed, <item>-<serial>. Where a scan landed comes from the next update here: counted (an expected serial now scanned),
  unexpected (newly in one of Portal's buckets), or failed when neither shows in 12 s.
  Messages (sealed):
    PC → phone  counts.land    { run, v, count, store, stats: [expected, scanned, missing, unexpected], odd?, part, parts, items }
                               items: [[itemId, name, group, [serial, …], counted, device]]  counted: '1' / '0' per serial, in order;
                                 device: deviceOf(name), '' when the name names none
                               odd (part 0 only): [[serial, bucket], …] the unexpected scans, at most 300
                counts.result  { run, code, state: counted | unexpected | failed, itemId?, bucket?, message? }
                counts.end     { run }
    phone → PC  counts.scan    { run, code }
                counts.join    { run }   Lay of the Land again
*/
AE.shard({
  id: 'countCheck',
  name: 'Lay of the Land',
  sites: ['portal.ubreakifix.net'],
  run() {
    const { h } = AE;
    const PATH_RE = /^\/boh\/inventory\/counts\/([^/]+)\/(edit|review)\b/;
    const PILL_ID = 'sg-lol-pill', PANEL_ID = 'sg-lol';
    const FULL_MS = 10 * 60 * 1000;   // full re-read (expected list + every serial list); scans update in between
    const BUCKETS = {
      unknownitem: 'Not in stock for this store',
      invalidformat: 'Not a serial (barcode, item number, date…)',
      duplicate: 'Scanned twice',
    };
    // The device an item is for, read from its name ("Samsung Galaxy S25 Ultra Back Glass, …" → "Galaxy S25 Ultra"); '' when it names none.
    const deviceOf = (() => {
      const cap = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
      const sp = (s) => (s ? ' ' + s : '');
      const RULES = [
        // iPhone 15 Pro Max, iPhone 6s Plus, iPhone 16e, iPhone XS Max, iPhone SE22 (SE 2022), iPhone Air
        [/\biphone\s*(\d{1,2}[se]?(?!\d)|xs|xr|x|se\s*(?:20(?=\d{2}))?(\d{2})?|air)(?:\s+(pro\s*max|pro|plus|max|mini))?(?![a-z0-9])/i, (m) => {
          const base = /^se/i.test(m[1]) ? 'SE' + sp(m[2] && '20' + m[2]) : /^\d/.test(m[1]) ? m[1].toLowerCase() : /^air$/i.test(m[1]) ? 'Air' : m[1].toUpperCase();
          return 'iPhone ' + base + sp(m[3] && cap(m[3].replace(/\s+/g, ' ')));
        }],
        // iPad Pro 11, iPad Air 4, iPad Mini 2/3, iPad 10.2
        [/\bipad\s*(pro|air|mini)?\s*(\d+(?:\.\d)?(?:\/\d+)*)?(?![a-z0-9])/i, (m) => 'iPad' + sp(m[1] && cap(m[1])) + sp(m[2])],
        [/\bipod\s+(touch|classic|nano)/i, (m) => 'iPod ' + cap(m[1])],
        // Galaxy Z Fold 7, Galaxy Z Flip 7 FE, Galaxy Fold (the first)
        [/\b(?:samsung\s+)?galaxy\s+(z\s*)?(fold|flip)\s*(\d+)?(?:\s+(fe|ultra))?(?![a-z0-9])/i,
          (m) => 'Galaxy ' + (m[1] || m[3] || /flip/i.test(m[2]) ? 'Z ' : '') + cap(m[2]) + sp(m[3]) + sp(m[4] && (/fe/i.test(m[4]) ? 'FE' : 'Ultra'))],
        // Galaxy S24 Ultra, Galaxy A37 5G, Galaxy Note 20 Ultra, Galaxy Tab S9 (5G kept on the A series only: there it is a different phone)
        [/\b(?:samsung\s+(?:galaxy\s+)?|galaxy\s+)(tab\s*[as]?\d+[a-z]?|note\s*\d+|[sam]\d{1,3}[a-z]?)(?:\s+(ultra|plus|\+|fe|edge|lite))?(\s+5g)?(?![a-z0-9])/i, (m) => {
          const model = m[1].replace(/^tab\s*/i, 'Tab ').replace(/^note\s*/i, 'Note ').replace(/^(Tab )?([a-z])(\d)/i, (_, t, l, d) => (t || '') + l.toUpperCase() + d).replace(/(\d)([a-z])$/i, (_, d, l) => d + l.toLowerCase());
          const mod = m[2] && (m[2] === '+' ? 'Plus' : /fe/i.test(m[2]) ? 'FE' : cap(m[2]));
          return 'Galaxy ' + model + sp(mod) + (m[3] && /^A/.test(model) ? ' 5G' : '');
        }],
        // Pixel 9 Pro XL, Pixel 9a, Pixel 10 Pro Fold, Pixel Fold
        [/\bpixel\s*(\d+a?|fold)(?:\s+(pro\s*fold|pro\s*xl|pro|xl))?(?![a-z0-9])/i,
          (m) => 'Pixel ' + (/fold/i.test(m[1]) ? 'Fold' : m[1].toLowerCase()) + sp(m[2] && cap(m[2].replace(/\s+/g, ' ')).replace('Xl', 'XL'))],
        [/\bmoto(?:rola)?\s+(?:moto\s+)?(razr|edge|g\s*stylus|g\s*power|g\d*)(?![a-z])/i, (m) => 'Moto ' + cap(m[1].replace(/\s+/g, ' ')).replace(/^G(?=\d)/, 'G')],
        [/\b(?:nintendo\s+)?switch(?:\s+(lite|oled|2))?(?![a-z0-9])/i, (m) => 'Nintendo Switch' + sp(m[1] && (/lite/i.test(m[1]) ? 'Lite' : m[1].toUpperCase()))],
        [/\b(?:playstation|ps)\s*(\d)?(?![a-z0-9])/i, (m) => 'PlayStation' + sp(m[1])],
        [/\bxbox(?:\s+(one|series)(?:\s+([sx]))?)?(?![a-z])/i, (m) => 'Xbox' + sp(m[1] && cap(m[1])) + sp(m[2] && m[2].toUpperCase())],
        [/\bapple\s+watch(?:\s+(series\s*\d+|se|ultra\s*\d*))?/i, (m) => 'Apple Watch' + sp(m[1] && cap(m[1].replace(/\s+/g, ' ')))],
        [/\bmacbook(?:\s+(pro|air))?/i, (m) => 'MacBook' + sp(m[1] && cap(m[1]))],
      ];
      return (name) => {
        const s = String(name || '');
        let best = null;
        for (const [re, fmt] of RULES) { const m = s.match(re); if (m && (!best || m.index < best.i)) best = { i: m.index, d: fmt(m) }; }
        return best ? best.d : '';
      };
    })();
    const byDevice = (a, b) => (!a.device - !b.device) || a.device.localeCompare(b.device, undefined, { numeric: true, sensitivity: 'base' });
    let state = null;   // { id, status: 'loading'|'ready'|'error', data, error, at }
    let loadingFor = null, tab = 'missing', query = '';
    let cat = 'all', sortBy = 'missing';         // category filter + sort (Missing tab): missing, name, category, device
    const open = new Set();                      // expanded entries ("item:<id>" / "bucket:<id>"); collapsed by default

    document.head.append(h('style', null, `
      #${PILL_ID} { position:fixed; z-index:2147483644; right:16px; bottom:88px; display:inline-flex; align-items:center; gap:8px; height:40px; padding:0 14px 0 6px;
        border:1px solid var(--aui-outline, #c6c6ca); border-radius:10000rem; cursor:pointer; background:var(--aui-surface, #fff); color:var(--aui-on-surface, #1a1c1e);
        box-shadow:0 8px 24px rgba(12,14,17,.2); font:600 14px Apercu, "Helvetica Neue", Helvetica, Arial, sans-serif; }
      #${PILL_ID}:hover { border-color:var(--aui-primary, #8223d2); }
      #${PILL_ID} .n { min-width:22px; height:22px; padding:0 7px; border-radius:10000rem; box-sizing:border-box; background:var(--aui-status-error, #b91a24); color:#fff; font:700 12px/22px Apercu, "Helvetica Neue", Helvetica, Arial, sans-serif; text-align:center; }
      #${PILL_ID} .n.zero { background:var(--aui-status-success, #136d31); }
      #${PILL_ID} .sg-aicon { width:28px; height:28px; }
      #${PANEL_ID} { position:fixed; z-index:2147483646; right:16px; bottom:140px; width:min(620px, calc(100vw - 32px)); max-height:calc(100vh - 200px); display:flex; flex-direction:column;
        padding:16px 16px 10px; font-size:14px; line-height:1.4; }
      #${PANEL_ID} .head { display:flex; align-items:center; gap:10px; margin-bottom:10px; }
      #${PANEL_ID} .head b { flex:1; font-size:17px; }
      #${PANEL_ID} .head .sub { font-weight:400; font-size:12px; color:var(--aui-on-surface-soft, #5d5e61); }
      #${PANEL_ID} .stats { display:grid; grid-template-columns:repeat(4, 1fr); gap:8px; margin-bottom:10px; }
      #${PANEL_ID} .stat { border:1px solid var(--aui-outline-soft, #eeedf1); border-radius:10px; padding:6px 10px; }
      #${PANEL_ID} .stat .v { font-size:20px; font-weight:700; font-variant-numeric:tabular-nums; }
      #${PANEL_ID} .stat .k { font-size:13px; font-weight:700; color:var(--aui-on-surface-soft, #5d5e61); }
      #${PANEL_ID} .stat.bad .v { color:var(--aui-status-error, #b91a24); }
      #${PANEL_ID} .tabs { display:flex; gap:2px; border-bottom:1px solid var(--aui-outline-soft, #eeedf1); margin-bottom:8px; }
      #${PANEL_ID} .tab { padding:6px 10px 7px; border:0; border-bottom:2px solid transparent; margin-bottom:-1px; background:none; cursor:pointer;
        color:var(--aui-on-surface-soft, #5d5e61); font:600 13px Apercu, "Helvetica Neue", Helvetica, Arial, sans-serif; }
      #${PANEL_ID} .tab.on { color:var(--aui-primary, #8223d2); border-bottom-color:var(--aui-primary, #8223d2); }
      #${PANEL_ID} .tools { display:flex; gap:6px; margin-bottom:8px; }
      #${PANEL_ID} .tools input { flex:1; min-width:0; height:32px; padding:0 10px; border:1px solid var(--aui-outline, #c6c6ca); border-radius:8px;
        background:var(--aui-surface, #fff); color:var(--aui-on-surface, #1a1c1e); font:13px Apercu, "Helvetica Neue", Helvetica, Arial, sans-serif; }
      #${PANEL_ID} .tools .sg-btn { height:32px; font-size:13px; }
      #${PANEL_ID} .list { overflow:auto; }
      #${PANEL_ID} .cats { display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin-bottom:8px; }
      #${PANEL_ID} .cat { height:26px; padding:0 10px; border:1px solid var(--aui-outline, #c6c6ca); border-radius:10000rem; background:none; cursor:pointer;
        color:var(--aui-on-surface, #1a1c1e); font:600 12px Apercu, "Helvetica Neue", Helvetica, Arial, sans-serif; }
      #${PANEL_ID} .cat.on { background:var(--aui-primary, #8223d2); border-color:var(--aui-primary, #8223d2); color:var(--aui-on-primary, #fff); }
      #${PANEL_ID} .cats select { height:26px; margin-left:auto; border:1px solid var(--aui-outline, #c6c6ca); border-radius:8px; background:var(--aui-surface, #fff);
        color:var(--aui-on-surface, #1a1c1e); font:12px Apercu, "Helvetica Neue", Helvetica, Arial, sans-serif; }
      #${PANEL_ID} .cats .sg-btn { height:26px; padding:0 10px; font-size:12px; }
      #${PANEL_ID} .section { margin:10px 0 2px; font-size:14px; font-weight:700; color:var(--aui-on-surface, #1a1c1e); }
      #${PANEL_ID} .item .t { cursor:pointer; user-select:none; }
      #${PANEL_ID} .item .t .chev { width:14px; height:14px; flex:none; align-self:center; color:var(--aui-on-surface-soft, #5d5e61); transition:transform .15s; transform:rotate(-90deg); }
      #${PANEL_ID} .item.open .t .chev { transform:none; }
      #${PANEL_ID} .item:not(.open) .serials { display:none; }
      #${PANEL_ID} .item.flash { animation:sg-lol-flash 1.6s ease-out; }
      @keyframes sg-lol-flash { 0%, 30% { background:color-mix(in srgb, #ffcc00 35%, transparent); } 100% { background:transparent; } }
      #${PANEL_ID} .item { padding:8px 2px; border-top:1px solid var(--aui-outline-soft, #eeedf1); }
      #${PANEL_ID} .item .t { display:flex; gap:8px; align-items:baseline; }
      #${PANEL_ID} .item .t b { flex:1; font-weight:600; }
      #${PANEL_ID} .item .t .q { font-size:12px; color:var(--aui-on-surface-soft, #5d5e61); white-space:nowrap; }
      #${PANEL_ID} .grp { font-size:11px; padding:0 6px; border-radius:10000rem; background:var(--aui-neutral-soft, #f1f0f4); color:var(--aui-on-neutral-soft, #2f3033); }
      #${PANEL_ID} .serials { display:flex; flex-wrap:wrap; gap:4px; margin-top:5px; }
      #${PANEL_ID} .serials button { border:1px solid var(--aui-outline-soft, #eeedf1); border-radius:6px; padding:2px 6px; background:var(--aui-surface-variant, #faf9fc);
        color:var(--aui-on-surface, #1a1c1e); font:12px ui-monospace, SFMono-Regular, Menlo, monospace; cursor:copy; }
      #${PANEL_ID} .serials button:hover { border-color:var(--aui-primary, #8223d2); }
      #${PANEL_ID} .sg-tint { border-color:var(--aui-primary-soft, #faecff); background:var(--aui-primary-soft, #faecff); color:var(--aui-primary, #8223d2); }
      #${PANEL_ID} .phone { display:flex; align-items:center; gap:8px; margin-bottom:10px; font-size:13px; color:var(--aui-on-surface-soft, #5d5e61); }
      #${PANEL_ID} .phone b { color:var(--aui-on-surface, #1a1c1e); }
      #${PANEL_ID} .phone .chip { height:24px; padding:0 10px; border-radius:12px; font-size:12px; font-weight:700; display:inline-flex; align-items:center;
        background:var(--aui-status-success-soft, #c5ffc8); color:var(--aui-status-success, #136d31); }
      #${PANEL_ID} .phone .chip.off { background:var(--aui-neutral-soft, #f1f0f4); color:var(--aui-on-neutral-soft, #2f3033); }
      #${PANEL_ID} .foot { font-size:12px; color:var(--aui-on-surface-soft, #5d5e61); padding-top:6px; }
    `));

    const countId = () => { const m = location.pathname.match(PATH_RE); return m ? decodeURIComponent(m[1]) : null; };
    const base = (id) => '/api/boh/counts/' + encodeURIComponent(id);

    // Fetch a few at a time: gentle on Portal.
    async function pool(items, n, fn) {
      const out = new Array(items.length);
      let i = 0;
      await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
      return out;
    }

    /*
      cache (per count): the expected list and each fetched serial list with
      the scanned quantity it was fetched at. An update after a scan re-reads
      only the scanned quantities, then refetches serial lists whose quantity
      changed — about 2 requests per scan. full = start over.
    */
    let cache = null;
    async function compute(id, full) {
      if (full || !cache || cache.id !== id) cache = { id, exp: null, serials: new Map(), fullAt: Date.now() };
      const [exp, it] = await Promise.all([
        cache.exp ? cache.exp : AE.api('GET', '/api/boh/counts/expectedSerials?journalId=' + encodeURIComponent(id)),
        AE.api('GET', base(id) + '/item'),
      ]);
      cache.exp = exp;
      const lines = (exp && exp.Lines) || [];
      const rows = (it && it.ScannedItemInformation) || [];
      const qty = new Map(rows.map((r) => [String(r.ItemId), Number(r.ScannedQuantity) || 0]));
      const partial = lines.filter((l) => { const n = qty.get(String(l.ItemId)) || 0; return n > 0 && n < l.SerialNumbers.length; });
      const buckets = rows.filter((r) => BUCKETS[r.ItemId] && r.ScannedQuantity > 0);
      const need = [...partial.map((l) => String(l.ItemId)), ...buckets.map((r) => r.ItemId)];
      const stale = need.filter((itemId) => { const c = cache.serials.get(itemId); return !c || c.qty !== qty.get(itemId); });
      const serialsOf = async (itemId) => { const j = await AE.api('GET', base(id) + '/' + encodeURIComponent(itemId) + '/serial'); return (j && j.ScannedSerialNumbers) || []; };
      await pool(stale, 4, async (itemId) => { cache.serials.set(itemId, { qty: qty.get(itemId), list: await serialsOf(itemId) }); });
      const listOf = (itemId) => (cache.serials.get(itemId) || { list: [] }).list;
      const missing = [];
      for (const l of lines) {
        const n = qty.get(String(l.ItemId)) || 0;
        let miss;
        if (n === 0) miss = l.SerialNumbers.slice();
        else if (n >= l.SerialNumbers.length) miss = [];
        else { const got = new Set(listOf(String(l.ItemId)).map((x) => x.SerialNumber)); miss = l.SerialNumbers.filter((x) => !got.has(x)); }
        if (miss.length) missing.push({ itemId: String(l.ItemId), name: l.ItemName, group: l.ItemGroup, device: deviceOf(l.ItemName), expected: l.SerialNumbers.length, missing: miss.sort() });
      }
      missing.sort((a, b) => b.missing.length - a.missing.length || a.name.localeCompare(b.name));
      const unexpected = [];
      for (const r of buckets) for (const x of listOf(r.ItemId)) unexpected.push({ serial: x.SerialNumber, bucket: r.ItemId, by: x.ScannedBy, at: x.ScannedDateTime });
      unexpected.sort((a, b) => a.bucket.localeCompare(b.bucket) || a.serial.localeCompare(b.serial));
      return {
        expected: Number(exp && exp.TotalExpected) || lines.reduce((n, l) => n + l.SerialNumbers.length, 0),
        scanned: rows.reduce((n, r) => n + (Number(r.ScannedQuantity) || 0), 0),
        missingCount: missing.reduce((n, m) => n + m.missing.length, 0),
        missing, unexpected, requests: 1 + (cache.exp === exp && !full ? 0 : 1) + stale.length,
      };
    }

    // quiet: keep showing the current numbers while updating; full: re-read everything.
    let running = null, again = false;
    async function load(id, quiet, full) {
      if (running) { again = true; return running; } // a scan burst: one update now, one after
      loadingFor = id;
      if (!quiet || !state || state.id !== id) { state = { id, status: 'loading' }; render(); }
      running = (async () => {
        const before = state && state.data;
        try {
          const data = await compute(id, full || !quiet);
          if (loadingFor !== id) return;
          // Which items just changed (to flash them in the list).
          const was = new Map((before ? before.missing : []).map((m) => [m.itemId, m.missing.length]));
          data.changed = before ? new Set(data.missing.filter((m) => was.get(m.itemId) !== m.missing.length).map((m) => m.itemId).concat([...was.keys()].filter((k) => !data.missing.some((m) => m.itemId === k)))) : new Set();
          state = { id, status: 'ready', data, at: Date.now(), fullAt: cache.fullAt };
          if (phone.run) { settle(); sendLand(); }
        } catch (e) {
          if (loadingFor !== id) return;
          if (!quiet) state = { id, status: 'error', error: e.message || String(e), at: Date.now() };
        }
        render();
      })();
      try { await running; } finally { running = null; }
      if (again) { again = false; return load(id, true); }
    }

    // Every scan saves through POST boh/counts/<id>/itemSerial. Portal keeps its
    // own fetch, so watch the browser's network log, and update shortly after
    // (scans come in bursts).
    let scanTimer = null;
    try {
      new PerformanceObserver((list) => {
        const id = countId();
        if (!id || !state || state.status === 'loading') return;
        const re = new RegExp('/api/boh/counts/' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/itemSerial(?:[?#]|$)');
        if (!list.getEntries().some((e) => re.test(e.name))) return;
        clearTimeout(scanTimer);
        scanTimer = setTimeout(() => load(id, true), 700);
      }).observe({ type: 'resource', buffered: false });
    } catch (_) { /* no PerformanceObserver: the 2-minute refresh still runs */ }


    // ---------- Scan with phone (the messages are listed at the top) ----------
    const link = () => (AE.linkshell && AE.settings.crystals.linkshell !== false && AE.linkshell.linked() ? AE.linkshell : null);
    const phone = { run: null, count: null, store: '', v: 0, sentAt: 0, dirty: false, unhold: null, scans: 0, last: null, pending: [], announce: (code) => AE.portal('scan', { scan: code }) };
    const SETTLE_MS = 12000, ODD_MAX = 300;
    let phoneChain = Promise.resolve();
    const norm = (x) => String(x == null ? '' : x).trim().toUpperCase();
    // A scanned code and a serial of Portal's: the same, or one is the other with the item number in front ("<item>-<serial>").
    const same = (a, b) => { a = norm(a); b = norm(b); return !!a && !!b && (a === b || a.endsWith('-' + b) || b.endsWith('-' + a)); };
    const linesOf = () => (cache && state && cache.id === state.id && cache.exp && cache.exp.Lines) || [];

    // Every expected serial, by item, with which are counted: what the phone's sets and its Lay of the Land show.
    function landRows() {
      const miss = new Map(state.data.missing.map((m) => [m.itemId, new Set(m.missing)]));
      return linesOf().map((l) => {
        const m = miss.get(String(l.ItemId)), ss = (l.SerialNumbers || []).map(String);
        return [String(l.ItemId), l.ItemName || '', l.ItemGroup || '', ss, ss.map((x) => (m && m.has(x) ? '0' : '1')).join(''), deviceOf(l.ItemName)];
      });
    }
    // force: send even if the phone is away (it waits on the relay); otherwise only the newest, once the phone is connected.
    function sendLand(force, wake) {
      const L = link();
      if (!L || !phone.run || !state || state.status !== 'ready' || state.id !== phone.count) return;
      if (!force && phone.sentAt === state.at) return;
      if (!force && !L.state().peer) { phone.dirty = true; return; }
      const d = state.data;
      phone.sentAt = state.at; phone.dirty = false; phone.v++;
      const odd = d.unexpected.slice(0, ODD_MAX).map((u) => [u.serial, u.bucket]);
      const base = (p) => Object.assign({ run: phone.run, v: phone.v, count: phone.count, store: phone.store,
        stats: [d.expected, d.scanned, d.missingCount, d.unexpected.length] }, p === 0 ? { odd } : {});
      L.sendParts('counts.land', base, landRows(), { size: 60, wake });
    }
    function phoneStart() {
      const id = countId(), L = link();
      if (!id || !L || phone.run || !state || state.status !== 'ready' || state.id !== id) return;
      AE.track('countCheck:phone');
      Object.assign(phone, { run: [...crypto.getRandomValues(new Uint8Array(8))].map((x) => x.toString(16).padStart(2, '0')).join(''),
        count: id, store: String((L.linked() || {}).store || ''), sentAt: 0, dirty: false, scans: 0, last: null, pending: [] });
      // The run lives in this tab: other tabs leave the Linkshell socket alone until it ends.
      phone.unhold = L.hold(() => { phone.unhold = null; phone.run = null; renderPanelIfOpen(); });
      sendLand(true, true);
      renderPanelIfOpen();
    }
    function phoneEnd() {
      if (!phone.run) return;
      const L = link();
      if (L) L.send('counts.end', { run: phone.run });
      phone.run = null; phone.pending = [];
      if (phone.unhold) { phone.unhold(); phone.unhold = null; }
      renderPanelIfOpen();
    }
    function renderPanelIfOpen() { if (document.getElementById(PANEL_ID)) renderPanel(); }

    // Where a code stands in the latest update: its item (an expected serial), whether that serial is counted, and how often it
    // is among the unexpected scans (with the bucket of the last).
    function where(code) {
      const out = { itemId: null, counted: false, odd: 0, bucket: null };
      if (!state || state.status !== 'ready') return out;
      for (const l of linesOf()) {
        const s = (l.SerialNumbers || []).find((x) => same(code, x));
        if (s == null) continue;
        out.itemId = String(l.ItemId);
        const m = state.data.missing.find((x) => x.itemId === out.itemId);
        out.counted = !(m && m.missing.includes(String(s)));
        break;
      }
      for (const u of state.data.unexpected) if (same(code, u.serial)) { out.odd++; out.bucket = u.bucket; }
      return out;
    }
    function result(code, st, extra) {
      const L = link();
      if (L && phone.run) L.send('counts.result', Object.assign({ run: phone.run, code, state: st }, extra || {}));
      if (st !== 'failed') { phone.scans++; phone.last = { code, st }; }
      renderPanelIfOpen();
    }
    // Answers each scan still waiting, from the latest update.
    function settle() {
      if (!phone.run || !phone.pending.length) return;
      const now = Date.now(), keep = [];
      for (const p of phone.pending) {
        const w = where(p.code);
        if (w.odd > p.before.odd) result(p.code, 'unexpected', { bucket: w.bucket });
        else if (w.counted && !p.before.counted) result(p.code, 'counted', { itemId: w.itemId });
        else if (now - p.at < SETTLE_MS) keep.push(p);
        else if (p.before.counted) result(p.code, 'unexpected', { bucket: 'duplicate', itemId: w.itemId });
        else result(p.code, 'failed', { message: "Portal didn't save it" });
      }
      phone.pending = keep;
    }
    // A scan, announced as Portal's scanner detection does (see the top).
    const announce = (code) => phone.announce(code);
    async function phoneScan(b) {
      if (!phone.run || !b || b.run !== phone.run) return;
      const code = String(b.code || '').trim();
      if (!code || code.length > 80) return result(code.slice(0, 80), 'failed', { message: 'Not a serial' });
      // Nothing is typed into a page Aethernet has stopped on, or one Portal has moved to another store.
      const why = await AE.linkshell.paused();
      if (!phone.run) return; // ended while that was asked
      if (why) return result(code, 'failed', { message: why });
      const m = location.pathname.match(PATH_RE);
      if (!m || decodeURIComponent(m[1]) !== phone.count) return result(code, 'failed', { message: "The count isn't open on the PC" });
      if (m[2] !== 'edit') return result(code, 'failed', { message: "The count isn't open for scanning" });
      phone.pending.push({ code, before: where(code), at: Date.now() });
      const r = announce(code);
      if (!r || r.error) { phone.pending = phone.pending.filter((p) => p.code !== code); return result(code, 'failed', { message: "Portal didn't take it" }); }
      await AE.sleep(300); // one at a time, as a handheld's
      const id = phone.count;
      setTimeout(() => { if (phone.pending.some((p) => p.code === code)) load(id, true); }, 4000);
      setTimeout(() => { if (phone.run && state && state.id === id) settle(); }, SETTLE_MS + 100);
    }
    if (AE.linkshell) {
      AE.linkshell.on('counts.scan', (b) => { phoneChain = phoneChain.then(() => phoneScan(b)).catch(() => {}); return phoneChain; });
      AE.linkshell.on('counts.join', (b) => { if (phone.run && b && b.run === phone.run) sendLand(true); });
      AE.linkshell.onState((st) => { if (st.peer && phone.dirty) sendLand(); });
    }
    this._test = { phone, load, phoneStart, phoneEnd, same, deviceOf, state: () => state }; // for test-client/count-scan.mjs

    function render() {
      const id = countId();
      let pill = document.getElementById(PILL_ID);
      if (!id || !state) { pill?.remove(); document.getElementById(PANEL_ID)?.remove(); return; }
      if (!pill) { pill = h('button', { type: 'button', id: PILL_ID, class: 'sg', onclick: togglePanel }); document.body.appendChild(pill); }
      const s = state;
      const key = s.status + (s.data ? s.data.missingCount + '/' + s.data.unexpected.length : '');
      if (pill.dataset.key !== key) {
        pill.dataset.key = key;
        pill.replaceChildren(h('span', { html: AE.actionIcon('countCheck', 28) }), 'Missing serials',
          s.status === 'loading' ? h('span', { class: 'sg-spin' })
            : s.status === 'error' ? h('span', { class: 'n', title: s.error }, '!')
              : h('span', { class: 'n' + (s.data.missingCount ? '' : ' zero') }, s.data.missingCount ? s.data.missingCount.toLocaleString() : '✓'));
        pill.title = 'Lay of the Land: expected serials not scanned yet' + (s.status === 'ready' ? ' (' + s.data.missingCount + ' missing, ' + s.data.unexpected.length + ' unexpected)' : '');
      }
      const panel = document.getElementById(PANEL_ID);
      const dataKey = s.status + '|' + (s.at || '');
      if (panel && panel.dataset.dataKey !== dataKey) renderPanel(); // not every second: that reset the scroll
    }

    function togglePanel(e) {
      e && e.stopPropagation();
      const p = document.getElementById(PANEL_ID);
      if (p) { p.remove(); return; }
      AE.track('countCheck:open');
      renderPanel();
    }

    const copy = async (text, what) => {
      try { await navigator.clipboard.writeText(text); AE.toast('Copied', what, 'ok', 2500); }
      catch (_) { AE.toast("Couldn't copy", 'Your browser blocked the clipboard.', 'err'); }
    };
    function download(d, id) {
      const q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
      const lines = [['Status', 'Serial', 'Item ID', 'Item', 'Group', 'Device', 'Scanned by', 'Scanned at'].join(',')];
      for (const m of d.missing) for (const s of m.missing) lines.push(['Missing', s, m.itemId, m.name, m.group, m.device, '', ''].map(q).join(','));
      for (const u of d.unexpected) lines.push(['Unexpected: ' + BUCKETS[u.bucket], u.serial, '', '', '', '', u.by, u.at].map(q).join(','));
      const a = h('a', { href: URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })), download: id + '-variance.csv' });
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    }

    const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6"/></svg>';
    // A collapsible entry: click the header to show/hide its serials (toggled in place, no redraw).
    let flash = new Set(); // entries changed by the last scan
    function entry(key, title, meta, serials) {
      const el = h('div', { class: 'item' + (open.has(key) ? ' open' : '') + (flash.has(key) ? ' flash' : ''), 'data-key': key },
        h('div', { class: 't', role: 'button', tabindex: '0', 'aria-expanded': String(open.has(key)) }, h('span', { html: CHEV, style: 'line-height:0' }), ...title, meta),
        h('div', { class: 'serials' }, serials));
      const head = el.firstChild;
      const flip = () => { const on = el.classList.toggle('open'); head.setAttribute('aria-expanded', String(on)); on ? open.add(key) : open.delete(key); };
      head.onclick = flip;
      head.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } };
      return el;
    }

    function renderPanel() {
      const id = countId();
      let p = document.getElementById(PANEL_ID);
      if (!p) { p = h('div', { id: PANEL_ID, class: 'sg sg-card', role: 'dialog', 'aria-label': 'Missing serials' }); document.body.appendChild(p); }
      const s = state;
      p.dataset.dataKey = s.status + '|' + (s.at || '');
      // Keep your place: remember the entry at the top of the view (and the ones after it,
      // in case it just finished and drops out), then scroll back to it after redrawing.
      const oldList = p.querySelector('.list');
      let anchor = null;
      if (oldList) {
        const top = oldList.getBoundingClientRect().top;
        const entries = [...oldList.querySelectorAll('[data-key]')];
        const k = entries.findIndex((el) => el.getBoundingClientRect().bottom > top + 1);
        if (k >= 0) anchor = { keys: entries.slice(k).map((el) => el.dataset.key), offset: entries[k].getBoundingClientRect().top - top, scroll: oldList.scrollTop };
      }
      const focused = document.activeElement && p.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
      const head = h('div', { class: 'head ae-head' }, h('span', { html: AE.actionIcon('countCheck', 26) }),
        h('b', null, 'Lay of the Land ', h('span', { class: 'sub' }, id + (s.at ? ' · updated ' + new Date(s.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''))),
        link() && s.status === 'ready' ? (phone.run
          ? h('button', { type: 'button', class: 'sg-btn', style: 'height:30px;font-size:13px', onclick: phoneEnd }, 'Stop')
          : h('button', { type: 'button', class: 'sg-btn sg-tint', style: 'height:30px;font-size:13px', onclick: phoneStart }, 'Scan with phone')) : null,
        h('button', { type: 'button', class: 'sg-btn', style: 'height:30px;font-size:13px', onclick: () => load(id, false, true) }, 'Refresh'),
        h('button', { type: 'button', class: 'sg-x', title: 'Close', onclick: () => { giveBackFocus(); p.remove(); } }, '✕'));
      if (s.status !== 'ready') {
        p.replaceChildren(head, h('div', { class: 'sg-soft', style: 'padding:10px 0' }, ...(s.status === 'loading' ? ['Comparing expected and scanned serials…']
          : ["Couldn't load this count. If you keep seeing this, ", AE.bugLinkEl('report a bug', { where: 'Lay of the Land', error: 'Loading count ' + id + ' failed: ' + s.error }), '!'])));
        return;
      }
      const d = s.data;
      flash = new Set([...(d.changed || [])].map((k) => 'item:' + k)); d.changed = new Set(); // flash once
      const stat = (k, v, bad) => h('div', { class: 'stat' + (bad ? ' bad' : '') }, h('div', { class: 'v' }, v.toLocaleString()), h('div', { class: 'k' }, k));
      const q = query.trim().toLowerCase();
      const hit = (...xs) => !q || xs.some((x) => String(x || '').toLowerCase().includes(q));
      const search = h('input', { type: 'search', placeholder: 'Search serial or item', value: query,
        oninput: (e) => { query = e.target.value; renderPanel(); clearTimeout(searchIdle); searchIdle = setTimeout(giveBackFocus, 4000); },
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); giveBackFocus(); } } });
      const tabBtn = (t, label, n) => h('button', { type: 'button', class: 'tab' + (tab === t ? ' on' : ''), onclick: () => { tab = t; renderPanel(); p.querySelector('.list').scrollTop = 0; } }, label + ' (' + n.toLocaleString() + ')');
      const serialBtn = (x, title) => h('button', { type: 'button', title: title || 'Copy', onclick: () => copy(x, x) }, x);
      const setAll = (keys, on) => { keys.forEach((k) => (on ? open.add(k) : open.delete(k))); renderPanel(); };

      let controls = null, list, shownMissing = [];
      if (tab === 'missing') {
        // Categories (Portal's item groups), with how many serials each is missing.
        const byCat = new Map();
        for (const m of d.missing) byCat.set(m.group || 'Other', (byCat.get(m.group || 'Other') || 0) + m.missing.length);
        const cats = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
        if (cat !== 'all' && !byCat.has(cat)) cat = 'all';
        const items = d.missing
          .filter((m) => cat === 'all' || (m.group || 'Other') === cat)
          .map((m) => ({ ...m, shown: hit(m.name, m.itemId, m.group, m.device) ? m.missing : m.missing.filter((x) => hit(x)) }))
          .filter((m) => m.shown.length)
          .sort(sortBy === 'name' ? (a, b) => a.name.localeCompare(b.name)
            : sortBy === 'category' ? (a, b) => (a.group || '').localeCompare(b.group || '') || b.missing.length - a.missing.length || a.name.localeCompare(b.name)
              : sortBy === 'device' ? (a, b) => byDevice(a, b) || b.missing.length - a.missing.length || a.name.localeCompare(b.name)
                : (a, b) => b.missing.length - a.missing.length || a.name.localeCompare(b.name));
        shownMissing = items.flatMap((m) => m.shown);
        const keys = items.map((m) => 'item:' + m.itemId);
        const anyClosed = keys.some((k) => !open.has(k));
        const sortSel = h('select', { 'aria-label': 'Sort', onchange: (e) => { sortBy = e.target.value; renderPanel(); giveBackFocus(); } },
          [['missing', 'Most missing first'], ['name', 'Item name A–Z'], ['category', 'By category'], ['device', 'By device']].map(([v, l]) => { const o = h('option', { value: v }, l); o.selected = v === sortBy; return o; }));
        controls = h('div', { class: 'cats' },
          h('button', { type: 'button', class: 'cat' + (cat === 'all' ? ' on' : ''), onclick: () => { cat = 'all'; renderPanel(); } }, 'All ' + d.missingCount.toLocaleString()),
          cats.map(([c, n]) => h('button', { type: 'button', class: 'cat' + (cat === c ? ' on' : ''), onclick: () => { cat = cat === c ? 'all' : c; renderPanel(); p.querySelector('.list').scrollTop = 0; } }, c + ' ' + n.toLocaleString())),
          sortSel,
          h('button', { type: 'button', class: 'sg-btn', onclick: () => setAll(keys, anyClosed) }, anyClosed ? 'Expand all' : 'Collapse all'));
        const byDev = new Map();
        if (sortBy === 'device') for (const m of items) byDev.set(m.device, (byDev.get(m.device) || 0) + m.missing.length);
        const rows = [];
        let lastGroup = null;
        for (const m of items) {
          if (sortBy === 'category' && m.group !== lastGroup) { lastGroup = m.group; rows.push(h('div', { class: 'section' }, (m.group || 'Other') + ' · ' + (byCat.get(m.group || 'Other') || 0) + ' missing')); }
          if (sortBy === 'device' && m.device !== lastGroup) { lastGroup = m.device; rows.push(h('div', { class: 'section' }, (m.device || 'Other') + ' · ' + byDev.get(m.device) + ' missing')); }
          rows.push(entry('item:' + m.itemId, [h('b', null, m.name), h('span', { class: 'grp' }, m.group)],
            h('span', { class: 'q' }, (m.missing.length === m.expected ? 'all ' + m.expected : m.missing.length + ' of ' + m.expected) + ' missing'),
            m.shown.map((x) => serialBtn(x))));
        }
        list = rows.length ? rows : [h('div', { class: 'sg-soft', style: 'padding:10px 0' }, d.missing.length ? 'Nothing matches.' : 'Every expected serial has been scanned.')];
      } else {
        const rows = d.unexpected.filter((u) => hit(u.serial, BUCKETS[u.bucket], u.by));
        const groups = Object.keys(BUCKETS).map((b) => [b, rows.filter((u) => u.bucket === b)]).filter(([, r]) => r.length);
        const keys = groups.map(([b]) => 'bucket:' + b);
        const anyClosed = keys.some((k) => !open.has(k));
        controls = groups.length ? h('div', { class: 'cats' }, h('span', { class: 'sg-soft', style: 'flex:1' }, 'Scans Portal didn\'t match to an expected serial.'),
          h('button', { type: 'button', class: 'sg-btn', onclick: () => setAll(keys, anyClosed) }, anyClosed ? 'Expand all' : 'Collapse all')) : null;
        list = groups.length ? groups.map(([b, r]) => entry('bucket:' + b, [h('b', null, BUCKETS[b])], h('span', { class: 'q' }, r.length + ' scan' + (r.length === 1 ? '' : 's')),
          r.map((u) => serialBtn(u.serial, 'Scanned by ' + (u.by || '?') + (u.at ? ', ' + new Date(u.at).toLocaleString() : '') + ' — click to copy'))))
          : [h('div', { class: 'sg-soft', style: 'padding:10px 0' }, d.unexpected.length ? 'Nothing matches.' : 'No unexpected scans.')];
      }
      const listEl = h('div', { class: 'list' }, list);
      const peer = phone.run && link() ? link().state().peer : false;
      const phoneLine = phone.run ? h('div', { class: 'phone' }, h('span', { class: 'chip' + (peer ? '' : ' off') }, 'Phone'),
        h('b', null, phone.scans.toLocaleString() + ' scanned'),
        phone.last ? '· ' + phone.last.code + ' ' + (phone.last.st === 'counted' ? 'counted' : 'unexpected') : null) : null;
      p.replaceChildren(head, phoneLine,
        h('div', { class: 'stats' }, stat('Expected', d.expected), stat('Scanned', d.scanned), stat('Missing', d.missingCount, d.missingCount > 0), stat('Unexpected', d.unexpected.length, d.unexpected.length > 0)),
        h('div', { class: 'tabs' }, tabBtn('missing', 'Missing', d.missingCount), tabBtn('unexpected', 'Unexpected', d.unexpected.length)),
        h('div', { class: 'tools' }, search,
          h('button', { type: 'button', class: 'sg-btn', onclick: () => copy(shownMissing.join('\n'), shownMissing.length + ' missing serials, one per line' + (cat !== 'all' || q ? ' (the ones shown)' : '')) }, 'Copy missing'),
          h('button', { type: 'button', class: 'sg-btn', onclick: () => download(d, id) }, 'Download CSV')),
        controls, listEl,
        h('div', { class: 'foot' }, 'Updates as items are scanned. Click an item to show its serials; click a serial to copy it.'));
      if (anchor) {
        const el = anchor.keys.map((k) => listEl.querySelector('[data-key="' + CSS.escape(k) + '"]')).find(Boolean);
        listEl.scrollTop = el ? el.getBoundingClientRect().top - listEl.getBoundingClientRect().top - anchor.offset : anchor.scroll;
      }
      if (focused) { const inp = p.querySelector('.tools input'); inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    }
    /*
      Scanners type into Portal's scan box (ending with Enter), so our UI must
      never keep keyboard focus: a scan would land in it — or its Enter would
      press one of our buttons. Buttons don't take focus when clicked; the sort
      menu and the search box hand it back to the page field used last.
    */
    const OURS = '#' + PANEL_ID + ', #' + PILL_ID;
    let lastPageField = null, searchIdle = null;
    document.addEventListener('focusin', (e) => {
      const t = e.target;
      if (t.closest && !t.closest(OURS) && t.matches('input, textarea, select, [contenteditable="true"]')) lastPageField = t;
    }, true);
    function giveBackFocus() {
      clearTimeout(searchIdle);
      const a = document.activeElement;
      // Leave it alone if it's already on something of the page's; otherwise (ours,
      // or dropped to <body> when a redraw removed the focused control) put it back.
      if (a && a !== document.body && a.closest && !a.closest(OURS)) return;
      if (lastPageField && lastPageField.isConnected && !lastPageField.disabled) lastPageField.focus({ preventScroll: true });
      else a.blur();
    }
    document.addEventListener('mousedown', (e) => {
      const t = e.target.closest && e.target.closest(OURS);
      if (t && !e.target.closest('input, select')) e.preventDefault(); // click without taking focus
    }, true);

    document.addEventListener('click', (e) => {
      const p = document.getElementById(PANEL_ID), path = e.composedPath();
      if (p && !path.includes(p) && !path.includes(document.getElementById(PILL_ID))) p.remove();
    });

    AE.onDom(() => { // a count page opened: start at once (2.23) instead of on the next tick
      const id = countId();
      if (id && (!state || state.id !== id) && loadingFor !== id) load(id);
      else if (!id && state) { state = null; loadingFor = null; render(); }
    });
    AE.every(1000, () => {
      const id = countId();
      if (phone.run && id !== phone.count) phoneEnd();
      if (!id) { if (state) { state = null; loadingFor = null; render(); } return; }
      if (!state || state.id !== id) { if (loadingFor !== id) load(id); }
      else if (state.status === 'ready' && Date.now() - (state.fullAt || state.at) > FULL_MS && !document.hidden) { state.fullAt = Date.now(); load(id, true, true); }
      render();
    });
  },
});
