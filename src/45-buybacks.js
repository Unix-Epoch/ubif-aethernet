/*
  Bountiful Yield (buyback add-all) — on a buyback order's "Add buyback parts" popout
  (and, since 2.16, an RMA order's "Add RMA parts" popout: one "Add all RMA
  parts" button; the serial is read from under the part name)
  (Buybacks tab), adds bulk-add buttons:

    Add all Apple devices (TLC)          destination "Asurion Reverse Logistics"
    Add all Samsung/Google parts (UROC)  destination mentions UROC

  Each clicks the row's own add button one at a time, keyed by serial number
  (the table re-renders after every add), waiting for the row to leave the
  list and the list to refill before the next. Safety limits stop a run from
  ever spinning: per-row retry cap, stall detection with a bounded tab-bounce
  recovery, a click cap and a wall-clock cap. A Stop button halts it.

  Attuned Sep 26 2026 from the standalone "Select All - Buybacks" v1.1.1
  (Tampermonkey on Zen). Its buttons often didn't appear because its @match
  was only /boh/inventory/buyback-order/* — Tampermonkey injects on a real
  page load and Portal is a single-page app, so arriving from any other
  portal page meant the script never ran (removing + re-adding it forced a
  reinject). As a shard it runs portal-wide and gates on the path itself.
*/
/*
  Scan with phone (Linkshell): on a buyback order's "Add buyback parts" popout, the phone scans B- labels and the PC adds each one
  in Portal with the two calls Portal's own scan makes (captured Nov 18, 2026, store 914; fixtures in test-client/buybacks.mjs):
    POST /api/boh/buyback-order-lines/{order}              { buybackOrderNumber, serialNumbers: [label] }
         → { BuybackOrderLines: [{ SerialId, DistroLabelId, … }], ErrorMessage, Success, DebugMessage }
    POST /api/boh/buyback-order-lines/{order}/scan-status  { buybackOrderNumber, distroLabels: [DistroLabelId] }
         → { ScanMultipleLabels: [{ ErrorMessage, Success, … }], ErrorMessage, Success, DebugMessage }
  Portal makes no call for a label that isn't eligible, so neither does Aethernet: a label that isn't an enabled row of the popout
  fails here with "Not eligible". Every answer short of Success: true is a failure, with Portal's ErrorMessage when it gives one.
  Messages (Linkshell, sealed; src/67-linkshell.js):
    PC → phone  buybacks.run     { run, order, store, part, parts, items: [[i, label, destination, state], …] }  state: pending | added | failed
                buybacks.result  { run, label, i, state, message? }   i = -1 for a label that isn't in the list
                buybacks.end     { run }
    phone → PC  buybacks.scan    { run, label }
                buybacks.join    { run }   the list again
*/
/*
  Import pullbacks (RMA order, "Add RMA parts" popout): adds the parts of a Pullbacks run (Elusive Jump, src/66-pullbacks.js;
  dev-only, so the button shows only where AE.pullbacks exists) to the RMA order and scans them. The source is the last completed
  run (AE.pullbacks.lastRun) or a results .xlsx the user picks, either way only the parts marked in Portal (AE.pullbacks.importable).
  1. The order is read (GET /api/boh/rma-order/{order}, details[].serial_id, as Retrace reads it).
  2. Each part not on it yet is added the way a person would: its popout row's own "+" is clicked, waiting for the row to leave
     the list (as Add all RMA parts), so Portal makes its own add call and only parts it lists can be added.
  3. The order is read again, and every part on it is scanned, one call each, as Portal's own scan does (captured live at 914,
     Dec 1, 2026):
       POST /api/boh/rma-order-lines/{order}/status  { rmaOrderNumber, serialNumbers: [serial] }  → { ErrorMessage, Success, DebugMessage }
     Anything short of Success: true is a failure, with Portal's ErrorMessage when it gives one.
  A part that ends up neither added nor on the order is listed as Not eligible. If the order can't be read, the parts added in
  step 2 and the parts with no popout row are scanned, and Portal's answer decides.
*/
AE.buybacks = {
  // call(method, path, body) → { status, json }. → { state: 'scanned' | 'failed', message? }
  async scanRma(call, order, serial) {
    const r = await call('POST', '/api/boh/rma-order-lines/' + encodeURIComponent(order) + '/status', { rmaOrderNumber: order, serialNumbers: [serial] });
    const said = (r.json && typeof r.json.ErrorMessage === 'string' && r.json.ErrorMessage.trim()) || '';
    if (!r.status) return { state: 'failed', message: 'No connection to Portal' };
    if (r.status < 200 || r.status >= 300) return { state: 'failed', message: said || 'Portal answered HTTP ' + r.status };
    if (!r.json || r.json.Success !== true) return { state: 'failed', message: said || "Portal didn't scan it" };
    return { state: 'scanned' };
  },
  // GET /api/boh/rma-order/{order} → the serials on it (upper case), or null when the answer has no details list.
  rmaSerials(order) {
    const d = order && Array.isArray(order.details) ? order.details : null;
    return d ? new Set(d.map((l) => String((l && l.serial_id) || '').trim().toUpperCase()).filter(Boolean)) : null;
  },
  isLabel: (v) => /^B-\S+$/i.test(String(v || '').trim()),
  // call(method, path, body) → { status, json }. → { state: 'added' | 'failed', message? }
  async addAndScan(call, order, label) {
    const fail = (message) => ({ state: 'failed', message });
    const said = (j) => (j && typeof j.ErrorMessage === 'string' && j.ErrorMessage.trim()) || '';
    const base = '/api/boh/buyback-order-lines/' + encodeURIComponent(order);
    const a = await call('POST', base, { buybackOrderNumber: order, serialNumbers: [label] });
    if (!a.status) return fail('No connection to Portal');
    if (a.status < 200 || a.status >= 300) return fail(said(a.json) || 'Portal answered HTTP ' + a.status);
    if (!a.json || a.json.Success !== true) return fail(said(a.json) || "Portal didn't add it");
    const lines = Array.isArray(a.json.BuybackOrderLines) ? a.json.BuybackOrderLines : [];
    const line = lines.find((l) => l && String(l.SerialId || '').toUpperCase() === label.toUpperCase());
    const distro = line && typeof line.DistroLabelId === 'string' && line.DistroLabelId.trim();
    if (!distro) return fail("Portal didn't return its distro label");
    const b = await call('POST', base + '/scan-status', { buybackOrderNumber: order, distroLabels: [distro] });
    if (!b.status) return fail('Added, but no connection to Portal to mark it scanned');
    const each = b.json && Array.isArray(b.json.ScanMultipleLabels) ? b.json.ScanMultipleLabels : [];
    const bad = each.find((x) => !x || x.Success !== true);
    if (b.status < 200 || b.status >= 300 || !b.json || b.json.Success !== true || bad) return fail(said(bad) || said(b.json) || 'Added, but not marked scanned');
    return { state: 'added' };
  },
};

AE.shard({
  id: 'buybacks',
  name: 'Bountiful Yield',
  sites: ['portal.ubreakifix.net'],
  run() {
    const { h } = AE;
    // Two pages, same idea: a buyback order's "Add buyback parts" popout and an
    // RMA order's "Add RMA parts" popout. The mode comes from the page.
    const MODES = {
      buyback: {
        path: /^\/boh\/inventory\/buyback-order\//, heading: /^\s*add\s+buyback\s+parts\s*$/i,
        headers: (hs) => hs.includes('serial number') && hs.includes('destination'), anchor: /^salvages\s*\(\d+\)/i,
      },
      rma: {
        path: /^\/boh\/inventory\/rma-order\//, heading: /^\s*add\s+rma\s+parts\s*$/i,
        headers: (hs) => hs.includes('part') && hs.includes('return value'), anchor: /^rmas\s*\(\d+\)/i,
      },
    };
    const mode = () => Object.keys(MODES).find((k) => MODES[k].path.test(location.pathname)) || null;
    const TOOLBAR_ID = 'sg-buyback-toolbar';

    // Safety limits — these are what stop a run from ever spinning forever.
    const SETTLE_MS = 8000;           // max wait for a clicked row to leave the list
    const REFRESH_MS = 8000;          // max wait for the list to repopulate after an add
    const GAP_MS = 300;               // pause between adds
    const MAX_STALLS = 3;             // consecutive no-effect clicks -> abort
    const MAX_TRIES = 2;              // attempts allowed per individual row
    const MAX_RECOVER = 2;            // tab-bounce recovery attempts per run
    const HARD_CAP = 500;             // absolute click ceiling per run
    const WALL_MS = 10 * 60 * 1000;   // absolute time ceiling per run

    const GROUPS = {
      apple: { label: 'Apple devices', hint: 'TLC', variant: 'sg-primary', test: (d) => /asurion\s+reverse\s+logistics/i.test(d) },
      samsungGoogle: { label: 'Samsung/Google parts', hint: 'UROC', variant: 'sg-outline', test: (d) => /\buroc\b/i.test(d) },
      rma: { label: 'RMA parts', hint: '', variant: 'sg-primary', test: () => true },
    };
    const groupsFor = (m) => (m === 'rma' ? ['rma'] : ['apple', 'samsungGoogle']);

    document.head.append(h('style', null, `
      #${TOOLBAR_ID} { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin:8px 0 12px; }
      #${TOOLBAR_ID} .sg-outline { border-color:var(--aui-primary,#8223d2); color:var(--aui-primary,#8223d2); }
      #${TOOLBAR_ID} .sg-outline:hover { background:var(--aui-primary-soft,#faecff); }
      #${TOOLBAR_ID} .sg-btn:disabled { opacity:.45; cursor:not-allowed; }
      #${TOOLBAR_ID} .count { font-weight:700; }
      #${TOOLBAR_ID} [data-group] { padding-left:7px; }
      #${TOOLBAR_ID} .status { display:inline-flex; align-items:center; gap:6px; font-size:13px; color:var(--aui-on-surface-soft,#5d5e61); }
      #${TOOLBAR_ID} .sg-spin { width:14px; height:14px; }
      #${TOOLBAR_ID} .sg-tint { border-color:var(--aui-primary-soft,#faecff); background:var(--aui-primary-soft,#faecff); color:var(--aui-primary,#8223d2); }
      #${TOOLBAR_ID} .chip { height:24px; padding:0 10px; border-radius:12px; font-size:12px; font-weight:700; display:inline-flex; align-items:center;
        background:var(--aui-status-success-soft,#c5ffc8); color:var(--aui-status-success,#136d31); }
      #${TOOLBAR_ID} .status b { color:var(--aui-on-surface,#1a1c1e); }
    `));

    const state = { running: false, cancel: false, status: '' };
    const sleep = AE.sleep;
    function waitUntil(fn, timeout) {
      return new Promise((resolve) => {
        const t0 = Date.now();
        const iv = setInterval(() => {
          let ok = false;
          try { ok = !!fn(); } catch (_) { ok = false; }
          if (ok) { clearInterval(iv); resolve(true); }
          else if (state.cancel || Date.now() - t0 > timeout) { clearInterval(iv); resolve(false); }
        }, 100);
      });
    }

    // ---------- page structure ----------
    // Dialog libraries sometimes keep a closed popout mounted (hidden); a
    // leftover from a previous buyback still matches the heading, so only
    // visible matches count, and the most recently mounted (last) wins.
    function isVisible(el) {
      if (!el) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      if (el.offsetParent === null && style.position !== 'fixed') return false;
      return true;
    }
    function getModal() {
      const m = mode();
      if (!m) return null;
      const heads = [...document.querySelectorAll('h1,h2,h3')]
        .filter((e) => MODES[m].heading.test(e.textContent || ''))
        .filter(isVisible);
      const hd = heads[heads.length - 1];
      let n = hd;
      for (let i = 0; i < 12 && n; i++) { n = n.parentElement; if (n && n.querySelector('table')) return n; }
      return null;
    }
    const tabButtons = (modal, re) => [...modal.querySelectorAll('button,[role="tab"]')].filter((b) => re.test((b.innerText || '').trim()));
    // The Damaged tab has identical columns; the active tab is the only reliable tell.
    function buybacksTabActive(modal) {
      if (mode() === 'rma') return true; // the RMA popout has no tabs
      const tabs = tabButtons(modal, /^buybacks\s*\(\d+\)$/i);
      return tabs.length > 0 && tabs.some((b) => b.getAttribute('aria-selected') === 'true');
    }
    function getTable(modal) {
      if (!modal) return null;
      const m = mode();
      return [...modal.querySelectorAll('table')].find((t) => {
        const hs = [...t.querySelectorAll('thead th')].map((x) => (x.innerText || '').trim().toLowerCase());
        return m && MODES[m].headers(hs);
      }) || null;
    }
    const colIdx = (table, re) => [...table.querySelectorAll('thead th')].findIndex((th) => re.test((th.innerText || '').trim()));
    const btnEnabled = (b) => b && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
    function getRows(table) {
      if (!table) return [];
      if (mode() === 'rma') {
        // Part cell = name with the serial underneath; the last cell holds "+".
        const pi = colIdx(table, /^part$/i), mi = colIdx(table, /manufacturer/i);
        if (pi < 0) return [];
        return [...table.querySelectorAll('tbody tr')].map((tr) => {
          const c = tr.children, text = c[pi] ? (c[pi].innerText || '').trim() : '';
          const serial = (text.match(/\b\d+-\d{6,}\b/) || [text.split('\n').pop().trim()])[0];
          return { tr, serial, dest: mi >= 0 && c[mi] ? (c[mi].innerText || '').trim() : '', btn: tr.querySelector('td:last-child button') };
        }).filter((r) => r.serial && btnEnabled(r.btn));
      }
      const si = colIdx(table, /serial\s*number/i), di = colIdx(table, /destination/i);
      if (si < 0 || di < 0) return [];
      return [...table.querySelectorAll('tbody tr')].map((tr) => {
        const c = tr.children;
        return { tr, serial: c[si] ? (c[si].innerText || '').trim() : '', dest: c[di] ? (c[di].innerText || '').trim() : '', btn: tr.querySelector('td:last-child button') };
      }).filter((r) => r.serial && btnEnabled(r.btn));
    }
    const groupRows = (table, key) => getRows(table).filter((r) => GROUPS[key].test(r.dest));
    // The list empties for a moment while it refetches after every add —
    // never treat that as "finished" without giving it time to come back.
    const listRepopulated = (key) => waitUntil(() => { const t = getTable(getModal()); return t && groupRows(t, key).length > 0; }, REFRESH_MS);
    // If clicks stop registering, bouncing tabs re-renders the rows with fresh handlers. Read-only, bounded.
    async function recover(key) {
      const modal = getModal();
      if (!modal || mode() === 'rma') return false; // no tabs to bounce on the RMA popout
      const bb = tabButtons(modal, /^buybacks\s*\(\d+\)$/i)[0];
      const dmg = tabButtons(modal, /^damaged\s*\(\d+\)$/i)[0];
      if (!bb) return false;
      if (dmg) { try { dmg.click(); } catch (_) {} await sleep(600); }
      try { bb.click(); } catch (_) {}
      await sleep(600);
      return listRepopulated(key);
    }

    // ---------- UI ----------
    function buildToolbar() {
      const mk = (key) => h('button', { type: 'button', class: 'sg sg-btn ' + GROUPS[key].variant, 'data-group': key, onclick: () => addAll(key) });
      const bar = h('div', { id: TOOLBAR_ID, class: 'sg', 'data-mode': mode() });
      bar._groups = groupsFor(mode()).map(mk);
      bar._stop = h('button', { type: 'button', class: 'sg sg-btn sg-danger', onclick: () => { if (phone.run) return phoneEnd(); state.cancel = true; setStatus('Stopping…'); } }, '■ Stop');
      bar._status = h('span', { class: 'status' });
      bar._phone = h('button', { type: 'button', class: 'sg sg-btn sg-tint', onclick: phoneStart }, 'Scan with phone');
      bar._chip = h('span', { class: 'chip' }, 'Phone');
      bar.append(...bar._groups, bar._phone, bar._chip, bar._stop, bar._status);
      return bar;
    }
    function refreshToolbar() {
      const bar = document.getElementById(TOOLBAR_ID);
      if (!bar) return;
      const table = getTable(getModal());
      const label = (key, n) => AE.actionIcon('buybacks', 18) + 'Add all ' + GROUPS[key].label + (GROUPS[key].hint ? ' (' + GROUPS[key].hint + ')' : '') + ' · <span class="count">' + n + '</span>';
      const setHtml = (el, html) => { if (el.innerHTML !== html) el.innerHTML = html; };
      for (const btn of bar._groups) {
        const n = table ? groupRows(table, btn.dataset.group).length : 0;
        setHtml(btn, label(btn.dataset.group, n));
        btn.disabled = state.running || n === 0;
        btn.style.display = phone.run ? 'none' : '';
      }
      const canPhone = mode() === 'buyback' && !!link() && !!orderNo();
      bar._phone.style.display = canPhone && !phone.run ? '' : 'none';
      bar._phone.disabled = state.running || !table || getRows(table).length === 0;
      bar._chip.style.display = phone.run ? '' : 'none';
      bar._stop.style.display = state.running || phone.run ? '' : 'none';
      const ph = phone.run ? '<b>' + phone.added + ' / ' + phone.items.length + '</b>' + (phone.last ? ' · ' + AE.esc(phone.last) + ' added' : '') : '';
      setHtml(bar._status, phone.run ? ph : (state.running ? '<span class="sg-spin"></span>' : '') + AE.esc(state.status || ''));
    }
    const setStatus = (t) => { state.status = t; refreshToolbar(); };

    function anchorFor(modal, table) {
      const p = [...modal.querySelectorAll('p,div,span,h4')]
        .find((e) => e.children.length <= 2 && MODES[mode()].anchor.test((e.innerText || '').trim()));
      if (p && p.parentElement) return { parent: p.parentElement, next: p.nextSibling };
      let n = table;
      while (n.parentElement && n.parentElement !== modal) n = n.parentElement;
      return { parent: n.parentElement || modal, next: n };
    }

    function sync() {
      const existing = document.getElementById(TOOLBAR_ID);
      if (!mode()) { if (existing && !state.running) existing.remove(); return; }
      if (existing && existing.dataset.mode !== mode() && !state.running) existing.remove();
      const modal = getModal();
      const table = modal ? getTable(modal) : null;
      if (!modal || !table || !buybacksTabActive(modal)) { if (existing && !state.running) existing.remove(); return; }
      if (!existing || !modal.contains(existing)) {
        if (existing) existing.remove();
        const { parent, next } = anchorFor(modal, table);
        parent.insertBefore(buildToolbar(), next);
      }
      refreshToolbar();
    }

    // ---------- the run ----------
    async function addAll(key) {
      if (AE.status.blocked('buybacks')) return;
      AE.track(mode() === 'rma' ? 'buybacks:addAllRma' : 'buybacks:addAll');
      if (state.running) return;
      const g = GROUPS[key];
      state.running = true; state.cancel = false;
      const tries = new Map();
      const t0 = Date.now();
      let clicks = 0, added = 0, stalls = 0, recoveries = 0;
      setStatus('Starting…');
      try {
        while (true) {
          if (state.cancel) { setStatus('Stopped — ' + added + ' added.'); break; }
          if (Date.now() - t0 > WALL_MS) { setStatus('Time limit reached — ' + added + ' added.'); break; }
          if (clicks >= HARD_CAP) { setStatus('Safety cap (' + HARD_CAP + ') reached — ' + added + ' added.'); break; }
          const modal = getModal();
          if (!modal) { setStatus('Popout closed — ' + added + ' added.'); break; }
          if (!buybacksTabActive(modal)) { setStatus('Left the Buybacks tab — ' + added + ' added.'); break; }
          const table = getTable(modal);
          if (!table) { setStatus('List not found — ' + added + ' added.'); break; }
          const rows = groupRows(table, key);
          if (!rows.length) {
            // Could be the post-add refresh rather than a finished list.
            setStatus('Waiting for the list to refresh… (' + added + ' added)');
            if (!(await listRepopulated(key))) {
              // RMAs have a line limit; Portal disables "+" once it's reached.
              const limited = mode() === 'rma' && /line limit for an rma/i.test((getModal() || {}).innerText || '');
              setStatus(limited ? 'RMA line limit reached — added ' + added + '.' : 'Done — added ' + added + ' ' + g.label + '.');
              break;
            }
            continue;
          }
          // Keyed by serial, never index; a per-serial attempt cap makes retry loops impossible.
          const next = rows.find((r) => (tries.get(r.serial) || 0) < MAX_TRIES);
          if (!next) { setStatus('Stopped — ' + added + ' added, ' + rows.length + ' would not add.'); break; }
          const serial = next.serial;
          tries.set(serial, (tries.get(serial) || 0) + 1);
          setStatus('Adding ' + g.label + ' — ' + added + ' done, ' + rows.length + ' left…');
          try { next.btn.click(); } catch (_) {}
          clicks++;
          const gone = await waitUntil(() => { const t = getTable(getModal()); return !t || !getRows(t).some((r) => r.serial === serial); }, SETTLE_MS);
          if (gone) { added++; stalls = 0; }
          else {
            stalls++;
            if (stalls >= MAX_STALLS) {
              if (recoveries < MAX_RECOVER) {
                recoveries++;
                setStatus('No response — refreshing the list (attempt ' + recoveries + '/' + MAX_RECOVER + ')…');
                const ok = await recover(key);
                stalls = 0;
                if (ok) continue;
              }
              setStatus('Stopped: adds stopped registering — ' + added + ' added. Check whether the order needs its parts scanned first.');
              break;
            }
          }
          await listRepopulated(key); // let the list come back before the next click
          await sleep(GAP_MS);
        }
      } finally {
        state.running = false; state.cancel = false;
        refreshToolbar();
      }
    }

    // ---------- Scan with phone (Linkshell; the messages are listed above AE.buybacks) ----------
    const link = () => (AE.linkshell && AE.settings.crystals.linkshell !== false && AE.linkshell.linked() ? AE.linkshell : null);
    const orderNo = () => (location.pathname.match(/^\/boh\/inventory\/buyback-order\/([^/?#]+)/) || [])[1] || null;
    const phone = { run: null, order: null, store: '', items: [], added: 0, last: '', unhold: null };
    let chain = Promise.resolve();
    async function call(method, path, body) {
      const init = { method, credentials: 'include', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) };
      let res, text;
      try { ({ res, text } = await AE.timedFetch(method, path, init, 20000)); }
      catch (_) { return { status: 0 }; }
      let json = null; try { json = text ? JSON.parse(text) : null; } catch (_) {}
      if (res.status === 401) AE.signedOut();
      return { status: res.status, json };
    }
    const RUN_PART = 40;
    function sendRun(wake) {
      const L = link();
      if (!L || !phone.run) return;
      L.sendParts('buybacks.run', { run: phone.run, order: phone.order, store: phone.store }, phone.items, { size: RUN_PART, wake });
    }
    function phoneStart() {
      const table = getTable(getModal()), order = orderNo();
      if (!table || !order || !link() || state.running || phone.run) return;
      if (AE.status.blocked('buybacks')) return;
      AE.track('buybacks:phone');
      phone.run = [...crypto.getRandomValues(new Uint8Array(8))].map((x) => x.toString(16).padStart(2, '0')).join('');
      phone.order = order; phone.added = 0; phone.last = '';
      phone.store = String((link().linked() || {}).store || '');
      phone.items = getRows(table).map((r, i) => [i, r.serial, r.dest, 'pending']);
      // The run lives in this tab: other tabs leave the Linkshell socket alone until it ends.
      phone.unhold = link().hold(() => { phone.unhold = null; phone.run = null; refreshToolbar(); });
      sendRun(true); refreshToolbar();
    }
    function phoneEnd() {
      if (!phone.run) return;
      const L = link();
      if (L) L.send('buybacks.end', { run: phone.run });
      phone.run = null; refreshToolbar();
      if (phone.unhold) { phone.unhold(); phone.unhold = null; }
    }
    // Bounce the tabs so the list drops what was just added (read-only, as recover()).
    async function refreshList() {
      const modal = getModal();
      const bb = modal && tabButtons(modal, /^buybacks\s*\(\d+\)$/i)[0], dmg = modal && tabButtons(modal, /^damaged\s*\(\d+\)$/i)[0];
      if (!bb || !dmg) return;
      try { dmg.click(); } catch (_) {}
      await sleep(400);
      try { bb.click(); } catch (_) {}
    }
    async function phoneScan(b) {
      if (!phone.run || !b || b.run !== phone.run) return;
      const raw = String(b.label || '').trim();
      const i = phone.items.findIndex((x) => x[1].toUpperCase() === raw.toUpperCase());
      const label = i >= 0 ? phone.items[i][1] : raw;
      const tell = (st, message) => {
        if (i >= 0) phone.items[i][3] = st;
        const L = link();
        if (L) L.send('buybacks.result', Object.assign({ run: phone.run, label, i, state: st }, message ? { message } : {}));
        refreshToolbar();
      };
      if (!AE.buybacks.isLabel(label)) return tell('failed', 'Not a buyback label');
      if (i >= 0 && phone.items[i][3] === 'added') return tell('added');
      // Nothing is added from a page Aethernet has stopped on, or one Portal has moved to another store.
      const why = await AE.linkshell.paused();
      if (!phone.run) return; // ended while that was asked
      if (why) return tell('failed', why);
      const modal = getModal(), table = modal && buybacksTabActive(modal) ? getTable(modal) : null;
      if (!table || orderNo() !== phone.order) return tell('failed', "Add buyback parts isn't open on the PC");
      if (!getRows(table).some((r) => r.serial.toUpperCase() === label.toUpperCase())) return tell('failed', 'Not eligible');
      const r = await AE.buybacks.addAndScan(call, phone.order, label);
      if (r.state === 'added') { phone.added++; phone.last = label; }
      tell(r.state, r.message);
      if (r.state === 'added') refreshList();
    }
    if (AE.linkshell) {
      AE.linkshell.on('buybacks.scan', (b) => { chain = chain.then(() => phoneScan(b)).catch(() => {}); return chain; });
      AE.linkshell.on('buybacks.join', (b) => { if (phone.run && b && b.run === phone.run) sendRun(); });
      AE.buybacks._test = { phone }; // the run, for test-client/buybacks.mjs
    }

    // ---------- Import pullbacks on an RMA order (described above AE.buybacks) ----------
    const RMA_BAR = 'sg-rma-pullbacks';
    const rmaOrderNo = () => (location.pathname.match(/^\/boh\/inventory\/rma-order\/([^/?#]+)/) || [])[1] || null;
    const canImport = () => !!rmaOrderNo() && !!AE.pullbacks && typeof AE.pullbacks.importable === 'function';
    const imp = { on: false, cancel: false, total: 0, done: 0, last: '', result: null };
    const S = '#' + RMA_BAR;
    document.head.append(h('style', null, `
      ${S} { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin:8px 0 12px; }
      ${S} .sg-btn:disabled { opacity:.45; cursor:not-allowed; }
      ${S} .count { font-weight:700; }
      ${S} .status { display:inline-flex; align-items:center; gap:6px; font-size:13px; color:var(--aui-on-surface-soft,#5d5e61); }
      ${S} .status b { color:var(--aui-on-surface,#1a1c1e); }
      ${S} .chip { height:24px; padding:0 10px; border-radius:12px; font-size:12px; font-weight:700; display:inline-flex; align-items:center;
        background:var(--aui-status-success-soft,#c5ffc8); color:var(--aui-status-success,#136d31); }
      ${S} .chip.pb { background:var(--aui-primary-soft,#faecff); color:var(--aui-primary,#8223d2); }
      ${S} .chip.bad { background:var(--aui-status-error-soft,#ffdad7); color:var(--aui-status-error,#b91a24); }
      ${S} .imp { position:relative; display:inline-flex; }
      ${S} .menu { position:absolute; top:calc(100% + 6px); left:0; z-index:10; min-width:280px; padding:6px; border-radius:10px;
        background:var(--aui-surface,#fff); border:1px solid var(--aui-outline-variant,#eeedf1); box-shadow:0 8px 24px rgba(12,14,17,.15); }
      ${S} .menu button { display:flex; align-items:center; gap:10px; width:100%; padding:9px 10px; border:0; border-radius:8px; background:none;
        font:600 13px inherit; color:var(--aui-on-surface,#1a1c1e); text-align:left; cursor:pointer; }
      ${S} .menu button:hover { background:var(--aui-primary-soft,#faecff); }
      ${S} .menu button .count { margin-left:auto; color:var(--aui-primary,#8223d2); }
      ${S} .menu hr { border:0; border-top:1px solid var(--aui-outline-variant,#eeedf1); margin:4px 0; }
      ${S} .fill { flex:1; }
      ${S} .report { flex-basis:100%; width:100%; border-collapse:collapse; font-size:13px; }
      ${S} .report th { text-align:left; font-weight:600; color:var(--aui-on-surface-soft,#5d5e61); padding:8px 6px; border-bottom:1px solid var(--aui-outline-variant,#eeedf1); }
      ${S} .report td { padding:8px 6px; color:var(--aui-status-error,#b91a24); font-weight:600; border-bottom:1px solid var(--aui-outline-variant,#f4f3f6); }
      ${S} .report td:last-child { text-align:right; }
    `));
    function buildRmaBar() {
      const bar = h('div', { id: RMA_BAR, class: 'sg' });
      bar._file = h('input', { type: 'file', accept: '.xlsx', hidden: true, onchange: () => { const f = bar._file.files[0]; bar._file.value = ''; if (f) importFile(f); } });
      bar._menu = h('div', { class: 'menu', hidden: true });
      bar._import = h('button', { type: 'button', class: 'sg sg-btn sg-primary', onclick: (e) => { e.stopPropagation(); importMenu(); } });
      bar._imp = h('span', { class: 'imp' }, bar._import, bar._menu, bar._file);
      bar._pb = h('span', { class: 'chip pb' }, 'Pullbacks');
      bar._ok = h('span', { class: 'chip' });
      bar._bad = h('span', { class: 'chip bad' });
      bar._status = h('span', { class: 'status' });
      bar._stop = h('button', { type: 'button', class: 'sg sg-btn sg-danger', onclick: () => { imp.cancel = true; } }, '■ Stop');
      bar._done = h('button', { type: 'button', class: 'sg sg-btn', onclick: () => { imp.result = null; refreshRma(); } }, 'Done');
      bar._report = h('table', { class: 'report' });
      bar.append(bar._imp, bar._pb, bar._ok, bar._bad, bar._status, h('span', { class: 'fill' }), bar._stop, bar._done, bar._report);
      return bar;
    }
    function refreshRma() {
      const bar = document.getElementById(RMA_BAR);
      if (!bar) return;
      const res = imp.result, show = (el, on) => { const d = on ? '' : 'none'; if (el.style.display !== d) el.style.display = d; };
      const last = AE.pullbacks.lastRun(), n = last ? last.items.length : 0;
      const html = AE.actionIcon('buybacks', 18) + 'Import pullbacks' + (n ? ' · <span class="count">' + n + '</span>' : '');
      if (bar._import.innerHTML !== html) bar._import.innerHTML = html;
      show(bar._imp, !imp.on && !res);
      if ((imp.on || res) && !bar._menu.hidden) bar._menu.hidden = true;
      show(bar._pb, imp.on); show(bar._stop, imp.on); show(bar._done, !!res);
      const st = imp.on ? '<b>' + imp.done + ' / ' + imp.total + '</b>' + (imp.last ? ' · …' + AE.esc(imp.last.slice(-6)) + (imp.phase === 'add' ? ' added' : ' scanned') : '') : res ? '' : AE.esc(imp.note || '');
      if (bar._status.innerHTML !== st) bar._status.innerHTML = st;
      show(bar._ok, !!res); show(bar._bad, !!(res && res.failed.length)); show(bar._report, !!(res && res.failed.length));
      if (res) {
        const ok = res.scanned + ' scanned', bad = res.failed.length + ' not scanned';
        if (bar._ok.textContent !== ok) bar._ok.textContent = ok;
        if (bar._bad.textContent !== bad) bar._bad.textContent = bad;
        if (bar._report._res !== res) {
          bar._report._res = res;
          bar._report.replaceChildren(h('tr', null, h('th', null, 'Serial number'), h('th', null, 'Description'), h('th')),
            ...res.failed.map((x) => h('tr', null, h('td', null, x.serial), h('td', null, x.description), h('td', null, x.message))));
        }
      }
    }
    // In the "Add RMA parts" popout, under Bountiful Yield's toolbar.
    function syncRma() {
      const bar = document.getElementById(RMA_BAR);
      const modal = canImport() && mode() === 'rma' ? getModal() : null, tb = modal && document.getElementById(TOOLBAR_ID);
      if (!tb || !modal.contains(tb)) { if (bar && !imp.on) bar.remove(); return; }
      if (!bar || bar.previousSibling !== tb) tb.after(bar || buildRmaBar());
      refreshRma();
    }
    function importMenu() {
      const bar = document.getElementById(RMA_BAR);
      if (!bar || imp.on) return;
      const last = AE.pullbacks.lastRun();
      if (!last || !last.items.length) return bar._file.click();
      if (!bar._menu.hidden) { bar._menu.hidden = true; return; }
      bar._menu.replaceChildren(
        h('button', { type: 'button', onclick: () => { bar._menu.hidden = true; importRun(last.items); } }, h('span', null, last.file || 'Scan Results.xlsx'), h('span', { class: 'count' }, String(last.items.length))),
        h('hr'),
        h('button', { type: 'button', onclick: () => { bar._menu.hidden = true; bar._file.click(); } }, 'Choose file'));
      bar._menu.hidden = false;
      const away = (e) => { if (!bar._imp.contains(e.target)) { bar._menu.hidden = true; document.removeEventListener('click', away, true); } };
      document.addEventListener('click', away, true);
    }
    async function importFile(f) {
      let items = [];
      try {
        const parsed = AE.pullbacks.parse(await AE.pullbacks.readXlsx(await f.arrayBuffer()));
        if (parsed.kind === 'results') items = AE.pullbacks.importable(parsed.items);
      } catch (_) {}
      if (!items.length) { imp.note = 'No marked pullbacks in ' + f.name; return refreshRma(); }
      importRun(items);
    }
    const keyOf = (v) => String(v || '').trim().toUpperCase();
    async function rmaLines(order) {
      const o = await call('GET', '/api/boh/rma-order/' + encodeURIComponent(order));
      return o.status === 200 ? AE.buybacks.rmaSerials(o.json) : null;
    }
    // Each part not on the order yet: its row's "+" in the popout, waiting for the row to leave the list (as addAll).
    async function addRows(want, added) {
      const tries = new Map(), t0 = Date.now();
      let clicks = 0;
      while (want.size && !imp.cancel && Date.now() - t0 < WALL_MS && clicks < HARD_CAP) {
        const table = getTable(getModal());
        if (!table) return;
        const pick = (t) => getRows(t).find((r) => want.has(keyOf(r.serial)) && (tries.get(keyOf(r.serial)) || 0) < MAX_TRIES);
        const next = pick(table);
        if (!next) {
          const empty = getRows(table).length === 0; // the list empties for a moment while it refetches after an add
          if (!(await waitUntil(() => { const t = getTable(getModal()); return t && pick(t); }, empty ? REFRESH_MS : 1500))) return;
          continue;
        }
        const key = keyOf(next.serial);
        tries.set(key, (tries.get(key) || 0) + 1);
        try { next.btn.click(); } catch (_) {}
        clicks++;
        if (await waitUntil(() => { const t = getTable(getModal()); return !t || !getRows(t).some((r) => keyOf(r.serial) === key); }, SETTLE_MS)) {
          want.delete(key); added.add(key); imp.done++; imp.last = next.serial; refreshRma();
        }
        await sleep(GAP_MS);
      }
    }
    async function importRun(items) {
      const order = rmaOrderNo();
      if (imp.on || state.running || !order) return;
      if (AE.status.blocked('buybacks')) return;
      AE.track('buybacks:importPullbacks');
      Object.assign(imp, { note: '', on: true, cancel: false, phase: 'add', total: 0, done: 0, last: '', result: null });
      state.running = true; refreshToolbar();
      const failed = [], added = new Set();
      let scanned = 0;
      refreshRma();
      try {
        const before = await rmaLines(order);
        const want = new Map(items.filter((it) => !before || !before.has(keyOf(it.serial))).map((it) => [keyOf(it.serial), it]));
        imp.total = want.size;
        await addRows(want, added);
        const lines = await rmaLines(order);
        const onOrder = (it) => added.has(keyOf(it.serial)) || (lines ? lines.has(keyOf(it.serial)) : !want.has(keyOf(it.serial)));
        Object.assign(imp, { phase: 'scan', total: items.filter(onOrder).length, done: 0, last: '' });
        refreshRma();
        for (const it of items) {
          if (!onOrder(it)) { failed.push(Object.assign({}, it, { message: imp.cancel ? 'Stopped' : 'Not eligible' })); continue; }
          if (imp.cancel || rmaOrderNo() !== order) { failed.push(Object.assign({}, it, { message: 'Stopped' })); continue; }
          const r = await AE.buybacks.scanRma(call, order, it.serial);
          if (r.state === 'scanned') { scanned++; imp.last = it.serial; } else failed.push(Object.assign({}, it, { message: r.message }));
          imp.done++; refreshRma();
          await sleep(GAP_MS);
        }
      } finally {
        imp.result = { scanned, failed };
        imp.on = false; imp.cancel = false;
        state.running = false; refreshToolbar();
        refreshRma();
      }
    }

    let tid = null;
    new MutationObserver(() => {
      if (tid) return;
      tid = setTimeout(() => { tid = null; try { sync(); } catch (_) {} try { syncRma(); } catch (_) {} }, 200);
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
    sync();
    syncRma();
  },
});
