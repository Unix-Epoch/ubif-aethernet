/*
  Refresh (`topup`): Top-up purchase orders (Dec 5, 2026).

  Portal's Purchase Orders page has "Create Purchase Order", a popup with two cards: Custom and Projection (Portal's boh bundle:
  data-testid purchase-order-type-custom / purchase-order-type-projection, button purchase-order-modal-create). Projection is replaced
  by Top-up: picking it and pressing Create Purchase Order closes Portal's popup and opens the top-up list from Retrace
  (GET tracker /retrace/topup, tracker-worker/src/retrace-topup.js), where lines can be unticked or changed. Create Purchase Order there
  makes a Distro draft (below) and opens it. Portal's own Confirm is what sends a PO; Aethernet never calls it.

  Portal calls (boh bundle, captured Nov 12, 2026; the same ones Portal's Custom card and draft PO page make):
    POST /api/boh/purchase-orders/create { vendor }                                  → { PurchaseOrderNumber }  (vendor "1" = Distro)
    POST /api/boh/purchase-order-lines/{po}/multi { purchaseOrderNumber, itemLines: [{ itemNumber, quantity }] }
    PATCH /api/boh/purchase-order-lines/{po}/multi { lineUpdates: [{ LineNumber, OrderedPurchaseQuantity, PurchasePrice }] }
    DELETE /api/boh/purchase-order-lines/{po}/{line}
    GET /api/boh/purchase-orders/{po}  (PurchaseOrderLinesV2: LineNumber, ItemNumber, OrderedPurchaseQuantity, PurchasePrice)
    POST /api/boh/purchase-orders?pageSize=50&page=1&searchTerm=<po> { orderType: 'draft' }  (Portal's Draft tab: an edit needs the PO there)
    POST /api/boh/purchase-orders/notes { purchaseOrderNumber, noteText }   (the PO page's Notes tab; at least 10 characters)
  Writes go through write(), which refuses any other path: POST …/{po}/confirm can't be sent from here.
  Portal may cap a line at the item's "Max Enforced Quantity" for the store: what it took is read back and reported.

  Requests from the AI connector (tracker-worker/src/po-drafts.js) wait for a person: when any are queued, the popup also shows an
  AI order card. It lists them by date and time; the one picked is filed (a draft, or new lines on an Aethernet draft) the same way,
  and the PO number or the error goes back to the connector.
  Who sent it (Dec 6): the admin site's Top-up tab ("Admin Order") or an AI agent, which must sign it. Both show on the card's buttons
  and are left as a note on the PO (noteFor).
*/
AE.topup = (() => {
  const DISTRO = '1';
  const ALLOWED = [
    ['POST', /^\/api\/boh\/purchase-orders\/create$/],
    ['POST', /^\/api\/boh\/purchase-order-lines\/[A-Za-z0-9]+\/multi$/],
    ['PATCH', /^\/api\/boh\/purchase-order-lines\/[A-Za-z0-9]+\/multi$/],
    ['DELETE', /^\/api\/boh\/purchase-order-lines\/[A-Za-z0-9]+\/\d+$/],
    ['POST', /^\/api\/boh\/purchase-orders\/notes$/],
  ];
  function write(method, path, body) {
    if (/confirm/i.test(path) || !ALLOWED.some(([m, re]) => m === method && re.test(path))) throw new Error('refused: ' + method + ' ' + path);
    return AE.api(method, path, body);
  }
  const enc = encodeURIComponent;
  const linesOf = (j) => (j && Array.isArray(j.PurchaseOrderLinesV2) ? j.PurchaseOrderLinesV2 : []);
  const read = (po) => AE.api('GET', '/api/boh/purchase-orders/' + enc(po));

  // What the PO holds now, next to what was asked: [{ item, qty, asked }].
  async function taken(po, asked) {
    const have = new Map();
    for (const l of linesOf(await read(po))) have.set(String(l.ItemNumber), (have.get(String(l.ItemNumber)) || 0) + (Number(l.OrderedPurchaseQuantity) || 0));
    return asked.map((x) => ({ item: x.item, qty: have.get(String(x.item)) || 0, asked: x.qty }));
  }

  // A Distro draft with these lines → { po, lines }
  async function makeDraft(lines) {
    const j = await write('POST', '/api/boh/purchase-orders/create', { vendor: DISTRO });
    const po = j && j.PurchaseOrderNumber;
    if (!po) throw new Error('Portal made no purchase order');
    const add = lines.filter((x) => x.qty > 0);
    if (add.length) await write('POST', '/api/boh/purchase-order-lines/' + enc(po) + '/multi', { purchaseOrderNumber: po, itemLines: add.map((x) => ({ itemNumber: String(x.item), quantity: x.qty })) });
    return { po, lines: await taken(po, add) };
  }

  async function isDraft(po) {
    const j = await AE.api('POST', '/api/boh/purchase-orders?pageSize=50&page=1&searchTerm=' + enc(po), { orderType: 'draft' });
    return !!(j && Array.isArray(j.value) && j.value.some((r) => r && r.PurchaseOrderNumber === po));
  }

  // Sets each item to its qty on a draft (0 removes it; items not listed stay) → { po, lines }
  async function editDraft(po, lines) {
    if (!(await isDraft(po))) throw new Error(po + ' is not a draft');
    const now = linesOf(await read(po)), byItem = new Map();
    for (const l of now) if (!byItem.has(String(l.ItemNumber))) byItem.set(String(l.ItemNumber), l);
    const updates = [], adds = [], drops = [];
    for (const x of lines) {
      const l = byItem.get(String(x.item));
      if (!l) { if (x.qty > 0) adds.push(x); continue; }
      if (x.qty === 0) drops.push(l.LineNumber);
      else if (Number(l.OrderedPurchaseQuantity) !== x.qty) updates.push({ LineNumber: l.LineNumber, OrderedPurchaseQuantity: x.qty, PurchasePrice: l.PurchasePrice });
    }
    if (updates.length) await write('PATCH', '/api/boh/purchase-order-lines/' + enc(po) + '/multi', { lineUpdates: updates });
    for (const n of drops) await write('DELETE', '/api/boh/purchase-order-lines/' + enc(po) + '/' + enc(n));
    if (adds.length) await write('POST', '/api/boh/purchase-order-lines/' + enc(po) + '/multi', { purchaseOrderNumber: po, itemLines: adds.map((x) => ({ itemNumber: String(x.item), quantity: x.qty })) });
    return { po, lines: await taken(po, lines) };
  }

  const tracker = (store, method, path, body) => AE.tracker.call(method, '/v1/' + store + '/tracker/retrace' + path, body);
  const plan = (store) => tracker(store, 'GET', '/topup');
  const recordDraft = (store, po) => tracker(store, 'POST', '/po-draft', { po, source: 'topup' });

  // Requests from the AI connector wait until a person in Portal files one (the AI order card): any Aethernet browser at the store can
  // reach the queue, so nothing is picked up on its own.
  // Who sent a request: the title on its button and the note left on the PO.
  const sentBy = (q) => (q.source === 'admin' ? 'Admin Order' : q.signature ? 'AI order · ' + q.signature : 'AI order');
  const noteFor = (q) => (q.source === 'admin' ? 'Admin Order' : (q.kind === 'edit' ? 'AI order change' : 'AI order') + (q.signature ? ', signed: ' + q.signature : ', unsigned'));
  const addNote = (po, text) => write('POST', '/api/boh/purchase-orders/notes', { purchaseOrderNumber: po, noteText: text });
  const requests = async (store) => ((await tracker(store, 'GET', '/po-requests')) || {}).requests || [];
  // Files the request this person picked → { id, kind, po } or { id, kind, error }
  async function fileRequest(store, id) {
    const q = (await tracker(store, 'POST', '/po-request/claim', { id, by: 'aethernet' })).request;
    try {
      const out = q.kind === 'edit' ? await editDraft(q.po, q.lines) : await makeDraft(q.lines);
      await tracker(store, 'POST', '/po-request', { id: q.id, po: out.po, lines: out.lines });
      // The PO is made: a note that fails is reported, not a failed order.
      const note = await addNote(out.po, noteFor(q)).then(() => null, (e) => String((e && e.message) || e));
      return { id: q.id, kind: q.kind, po: out.po, note };
    } catch (e) {
      await tracker(store, 'POST', '/po-request', { id: q.id, error: String((e && e.message) || e).slice(0, 300) }).catch(() => {});
      return { id: q.id, kind: q.kind, error: String((e && e.message) || e) };
    }
  }

  return { DISTRO, write, makeDraft, editDraft, isDraft, plan, recordDraft, requests, fileRequest, sentBy, noteFor };
})();

if (AE.shard) AE.shard({
  id: 'topup',
  name: 'Refresh',
  sites: ['portal.ubreakifix.net'],
  run() {
    const { h } = AE, X = AE.topup;
    const LIST_RE = /^\/boh\/inventory\/purchase-orders\/?$/;
    const PROJ = '[data-testid="purchase-order-type-projection"]', CUSTOM = '[data-testid="purchase-order-type-custom"]', CREATE = '[data-testid="purchase-order-modal-create"]';
    const PROJ_TEXT = ['Projection', 'Create a purchase order based on projected parts usage'], OUR_TEXT = ['Top-up', "Create a purchase order from Retrace's top-up list"];
    const AI_TEXT = ['AI order', 'File a purchase order made in a chat or on the admin site'];
    let picked = false, asked = null;
    const when = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const parts = (q) => q.lines.reduce((a, l) => a + l.qty, 0);
    const money = (n) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    document.head.append(h('style', null, `
      .ae-tu { width:min(640px, 100%); padding:24px; font-size:14px; }
      .ae-tu h2 { margin:0 0 14px; font-size:20px; font-weight:700; }
      .ae-tu .ae-tu-scroll { max-height:min(60vh, 520px); overflow:auto; margin:0 -4px 14px; padding:0 4px; }
      .ae-tu table { width:100%; border-collapse:collapse; }
      .ae-tu th { text-align:left; font-weight:600; color:var(--aui-neutral-text-soft, #5d5e61); padding:6px; border-bottom:1px solid var(--ae-edge); white-space:nowrap; position:sticky; top:0; background:var(--ae-card); }
      .ae-tu td { padding:7px 6px; border-bottom:1px solid var(--ae-edge); vertical-align:middle; }
      .ae-tu .n { text-align:right; }
      .ae-tu .it small { display:block; color:var(--aui-neutral-text-soft, #5d5e61); }
      .ae-tu tr.off td { opacity:.5; }
      .ae-tu .qty { display:inline-flex; align-items:center; border:1px solid var(--ae-edge); border-radius:8px; height:28px; }
      .ae-tu .qty button { width:24px; border:0; background:none; color:var(--aui-primary, #8223d2); font-weight:700; cursor:pointer; }
      .ae-tu .qty b { min-width:24px; text-align:center; }
      .ae-tu .tag { display:inline-block; font-size:12px; font-weight:700; padding:2px 8px; border-radius:10px; background:var(--aui-neutral-soft, #e3e2e7); }
      .ae-tu .tag.nf { background:var(--aui-status-warning-soft, #fff0c0); color:var(--aui-status-on-warning-soft, #3d2e00); }
      .ae-tu .tot { display:flex; justify-content:space-between; font-weight:700; margin-bottom:16px; }
    `));

    // Portal's Projection card becomes Top-up (its own card, so the radio look comes from Portal).
    function relabel(card) {
      if (card.dataset.aeTopup) return;
      card.dataset.aeTopup = '1';
      const walk = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = PROJ_TEXT.indexOf(n.nodeValue.trim());
        if (i >= 0) n.nodeValue = OUR_TEXT[i];
      }
    }
    // A copy of Portal's Custom card with our words that runs `open` at once: Top-up when Portal shows no Projection card (its
    // layout feature off), and AI order.
    function addCard(custom, key, text, open) {
      if (custom.parentElement.querySelector('[data-ae-card="' + key + '"]')) return;
      const c = custom.cloneNode(true);
      c.removeAttribute('data-testid'); c.dataset.aeCard = key;
      c.querySelectorAll('input').forEach((i) => { i.checked = false; i.name = 'ae-' + key; });
      const walk = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (n.nodeValue.trim() === 'Custom') n.nodeValue = text[0];
        else if (n.nodeValue.trim() === 'Create a purchase order from scratch') n.nodeValue = text[1];
      }
      c.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closePortal(c); open(); }, true);
      custom.parentElement.append(c);
    }
    function closePortal(inside) {
      const modal = inside.closest('[role="dialog"]') || document;
      const cancel = [...modal.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Cancel');
      if (cancel) cancel.click();
    }

    AE.onDom(() => {
      if (!LIST_RE.test(location.pathname)) return;
      const proj = document.querySelector(PROJ), custom = document.querySelector(CUSTOM);
      if (proj) relabel(proj);
      else if (custom) addCard(custom, 'topup', OUR_TEXT, openList);
      if (!custom) { asked = null; return; }
      if (!asked) {
        asked = AE.profile().then((p) => X.requests(p.storeId)).catch(() => []);
        asked.then((list) => { if (list.length && custom.isConnected) addCard(custom, 'ai', AI_TEXT, () => openRequests(list)); });
      }
    });
    document.addEventListener('click', (e) => {
      if (!LIST_RE.test(location.pathname)) return;
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (t.closest(PROJ)) picked = true;
      else if (t.closest(CUSTOM)) picked = false;
      else if (t.closest(CREATE) && picked && document.querySelector(PROJ)) {
        e.preventDefault(); e.stopImmediatePropagation();
        picked = false;
        closePortal(t);
        openList();
      }
    }, true);

    async function openList() {
      AE.track('topup');
      AE.confirm.css();
      const body = h('div', { class: 'ae-tu-scroll' }, h('span', { class: 'sg-spin' }));
      const tot = h('div', { class: 'tot' });
      const go = h('button', { type: 'button', class: 'sg-btn sg-lg sg-primary', disabled: true }, 'Create Purchase Order');
      const cancel = h('button', { type: 'button', class: 'sg-btn sg-lg', onclick: () => close() }, 'Cancel');
      const card = h('div', { class: 'sg sg-card ae-tu', role: 'dialog', 'aria-modal': 'true' }, h('h2', { class: 'ae-head' }, 'Top-up'), body, tot, h('div', { class: 'sg-actions' }, go, cancel));
      const scrim = h('div', { class: 'sg sg-confirm-scrim', onclick: (e) => { if (e.target === scrim) close(); } }, card);
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
      const close = () => { scrim.remove(); document.removeEventListener('keydown', onKey, true); };
      document.addEventListener('keydown', onKey, true);
      document.body.append(scrim);

      let store, rows;
      try {
        store = (await AE.profile()).storeId;
        rows = (await X.plan(store)).lines.map((l) => ({ ...l, on: !l.skip, n: l.qty }));
      } catch (e) {
        close();
        AE.toast("Couldn't load the top-up", { html: AE.bugLink('Report a bug', { where: 'Top-up', error: String((e && e.message) || e) }) }, 'err');
        return;
      }
      const draw = () => {
        const on = rows.filter((r) => r.on && r.n > 0);
        tot.replaceChildren(h('span', null, on.reduce((a, r) => a + r.n, 0) + ' parts'), h('span', null, money(on.reduce((a, r) => a + r.n * (r.price || 0), 0))));
        go.disabled = !on.length;
      };
      if (!rows.length) { body.replaceChildren(h('div', null, 'Nothing to top up')); draw(); return; }
      const tr = (r) => {
        const box = h('input', { type: 'checkbox', checked: r.on, onchange: () => { r.on = box.checked; row.classList.toggle('off', !r.on); draw(); } });
        const n = h('b', null, String(r.n));
        const step = (d) => { r.n = Math.max(1, Math.min(50, r.n + d)); n.textContent = String(r.n); draw(); };
        const row = h('tr', { class: r.on ? '' : 'off' },
          h('td', null, box),
          h('td', { class: 'it' }, r.name || r.item, h('small', null, r.item)),
          h('td', { class: 'n' }, String(r.used28)), h('td', { class: 'n' }, String(r.available)), h('td', { class: 'n' }, String(r.onOrder)),
          h('td', { class: 'n' }, r.skip && !r.on ? h('span', { class: 'tag' + (r.skip === 'not_filled' ? ' nf' : '') }, r.skip === 'jit' ? 'JIT' : 'Not filled')
            : h('span', { class: 'qty' }, h('button', { type: 'button', onclick: () => step(-1) }, '−'), n, h('button', { type: 'button', onclick: () => step(1) }, '+'))));
        if (r.skip) box.addEventListener('change', () => row.replaceWith(tr(r)));
        return row;
      };
      body.replaceChildren(h('table', null,
        h('tr', null, h('th'), h('th', null, 'Item'), h('th', { class: 'n' }, 'Used 4 wk'), h('th', { class: 'n' }, 'Available'), h('th', { class: 'n' }, 'On order'), h('th', { class: 'n' }, 'Order')),
        ...rows.map(tr)));
      draw();
      go.onclick = async () => {
        go.disabled = true; go.replaceChildren(h('span', { class: 'sg-spin' }));
        try {
          const out = await X.makeDraft(rows.filter((r) => r.on && r.n > 0).map((r) => ({ item: r.item, qty: r.n })));
          await X.recordDraft(store, out.po).catch(() => {});
          close();
          location.assign('/boh/inventory/purchase-orders/' + encodeURIComponent(out.po));
        } catch (e) {
          go.replaceChildren('Create Purchase Order'); go.disabled = false;
          AE.toast('Failed to create Purchase Order.', { html: AE.bugLink('Report a bug', { where: 'Top-up', error: String((e && e.message) || e) }) }, 'err');
        }
      };
    }

    // AI orders: pick one by who sent it and when; only the one picked is filed.
    async function openRequests(list) {
      AE.track('topup');
      const id = await AE.confirm({ title: 'AI order', choices: list.map((q) => ({ value: q.id,
        label: X.sentBy(q) + ' · ' + when(q.at) + ' · ' + (q.kind === 'edit' ? q.po : parts(q) + (parts(q) === 1 ? ' part' : ' parts')) })) });
      if (id == null) return;
      const busy = AE.toast('Filing AI order…', '', 'busy');
      try {
        const store = (await AE.profile()).storeId, r = await X.fileRequest(store, id);
        busy.remove();
        if (r.error) throw new Error(r.error);
        if (r.note) {
          const url = '/boh/inventory/purchase-orders/' + encodeURIComponent(r.po);
          return AE.toast('Filed ' + r.po + ". Its note didn't save.", { html: '<a href="' + url + '">Open ' + AE.esc(r.po) + '</a> ' + AE.bugLink('Report a bug', { where: 'AI order note', error: r.note }) }, 'err');
        }
        location.assign('/boh/inventory/purchase-orders/' + encodeURIComponent(r.po));
      } catch (e) {
        busy.remove();
        AE.toast('Failed to create Purchase Order.', { html: AE.esc(String((e && e.message) || e)) + ' ' + AE.bugLink('Report a bug', { where: 'AI order', error: String((e && e.message) || e) }) }, 'err');
      }
    }
  },
});
