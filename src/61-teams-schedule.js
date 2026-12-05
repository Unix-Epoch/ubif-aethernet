/*
  Import from Teams — sets Portal's weekly schedule (My Store → Technician Assignments) to a Microsoft Teams Shifts schedule export.
  Part of Tactician (its run() mounts the button); dev channel only (DEV_ONLY_FILES) until released.

  The file: Shifts → Export schedule (ScheduleImportFormat_<from>_TO_<to>_TEAM_<id>.xlsx). Sheets read:
    Shifts    Member ("Last, First"), Work Email, Start Date (M/D/YYYY), Start Time (HH:mm), End Date, End Time, Custom Label, Shared
    Time Off  Member, Work Email, Start Date, Start Time, End Date, End Time, Shared
    Members   Member, Work Email (everyone on the team, shifts or not)
  Only Shared rows count ("1. Shared"; a file without the column counts every row). The dates covered are the file name's range,
  else the first to the last date in the file. Dates and times may also come as Excel numbers.

  Portal (admin bundle, captured Nov 12 2026; Portal's own schedule editor makes the same calls):
    GET    /api/technician/{storeId}/schedules?fromDate&toDate  → { userSchedules: [{ userId, givenName, familyName,
             schedules: [{ userScheduleId, startTime, endTime, roles: [{ userScheduleRoleId, roleType: { userScheduleRoleTypeId, name } }] }] }] }
    GET    /api/technician/schedule/role-types                  → { roleTypes: [{ userScheduleRoleTypeId, name, category }] } (category Remote: not for store staff)
    POST   /api/technician/shifts/create   { userId, roleId, startDateTime, endDateTime }   local store time 'YYYY-MM-DDTHH:mm:00'
    PUT    /api/technician/shifts/update   { userScheduleId, userScheduleRoleId, userScheduleRoleTypeId, startDateTime, endDateTime }
    DELETE /api/technician/shifts/delete-by-range { userId, startDate, endDate }             clears a person's days
  Portal shows one shift per person per day and edits only today and later; the import does the same.

  What it does, per matched person and day from today on, in the file's dates:
    Teams time off that day           → the day is cleared in Portal (Off)
    a Teams shift, nothing in Portal  → created (New)
    both, times or role differ        → Portal's shift updated (Changed); two Portal shifts that day → cleared, then created
    Portal shift, nothing in Teams    → cleared (Removed)
  Conflicts are shown on the day: two Teams shifts the same day (the first is used), a shift and time off the same day (time off wins).
  Teams people with no Portal match are listed and left out; Portal people with no Teams match are never touched.
  People are matched by name ("Last, First" ↔ familyName, givenName) and the pick is kept per store in this browser by work email,
  with each person's role (default: their latest Portal shift's role, else Technician). A Teams Custom Label equal to a role's name
  sets that shift's role.
  The button is disabled when Portal's own "copy week before" is (no schedule write access).
*/
AE.teamsSchedule = (() => {
  const MATCH_KEY = 'ae_teams_matches';
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const addDays = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
  const norm = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  // ------------------------------------------------------------ the export
  // A date cell → 'YYYY-MM-DD' ('12/1/2026', '2026-12-01' or an Excel day number).
  function dateOf(v) {
    if (typeof v === 'number' && Number.isFinite(v)) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 864e5); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
    const s = String(v == null ? '' : v).trim();
    let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    if (m) return m[3] + '-' + pad(m[1]) + '-' + pad(m[2]);
    m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    return m ? m[1] + '-' + m[2] + '-' + m[3] : null;
  }
  // A time cell → 'HH:mm' ('10:00', '7:30 PM' or an Excel day fraction).
  function timeOf(v) {
    if (typeof v === 'number' && Number.isFinite(v)) { const min = Math.round((v % 1) * 1440) % 1440; return pad(Math.floor(min / 60)) + ':' + pad(min % 60); }
    const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?$/i.exec(String(v == null ? '' : v).trim());
    if (!m) return null;
    let hr = Number(m[1]);
    if (m[3]) { const pm = /^p/i.test(m[3]); hr = hr % 12 + (pm ? 12 : 0); }
    return hr < 24 && Number(m[2]) < 60 ? pad(hr) + ':' + m[2] : null;
  }
  const shared = (v) => v == null || v === '' || /^\s*1\b|^\s*shared\s*$/i.test(String(v));
  function table(rows) {
    if (!rows || !rows.length) return [];
    const head = (rows[0] || []).map((x) => norm(x));
    const col = (name) => head.indexOf(norm(name));
    return rows.slice(1).filter((r) => r && r.some((x) => x != null && x !== '')).map((r) => {
      const o = {};
      head.forEach((k, i) => { if (k) o[k] = r[i] == null ? null : r[i]; });
      o.$col = col;
      return o;
    });
  }
  const rangeOfName = (name) => { const m = /(\d{4}-\d{2}-\d{2})_TO_(\d{4}-\d{2}-\d{2})/i.exec(name || ''); return m ? { from: m[1], to: m[2] } : null; };

  /*
    sheets: { Shifts: rows, 'Time Off': rows, Members: rows } (rows as AE.pullbacks.readXlsx gives them). →
      { from, to, people: [{ email, name }], shifts: [{ email, date, start, endDate, end, label }], off: [{ email, date }], bad: n }
  */
  function parseExport(sheets, fileName) {
    const people = new Map(), shifts = [], off = [];
    let bad = 0;
    const person = (r) => {
      const email = String(r['work email'] || '').trim().toLowerCase(), name = String(r.member || '').replace(/\s+,/g, ',').replace(/\s+/g, ' ').trim();
      const key = email || 'name:' + norm(name);
      if (!people.has(key) && (email || name)) people.set(key, { email: key, name: name || email });
      return key;
    };
    // Members with no shifts in the file still count: their Portal days get cleared.
    for (const r of table(sheets.Members)) if (r.member || r['work email']) person(r);
    for (const r of table(sheets.Shifts)) {
      if (!shared(r.shared)) continue;
      const date = dateOf(r['start date']), start = timeOf(r['start time']), endDate = dateOf(r['end date']) || date, end = timeOf(r['end time']);
      if (!date || !start || !end || !(r.member || r['work email'])) { bad++; continue; }
      shifts.push({ email: person(r), date, start, endDate, end, label: r['custom label'] ? String(r['custom label']).trim() : '' });
    }
    for (const r of table(sheets['Time Off'])) {
      if (!shared(r.shared)) continue;
      const from = dateOf(r['start date']), to = dateOf(r['end date']) || from, endT = timeOf(r['end time']) || '00:00';
      if (!from || !(r.member || r['work email'])) { bad++; continue; }
      const email = person(r);
      // Ends at midnight → that day isn't covered; ends later → it is. A same-day entry always covers its day.
      const last = to > from && endT === '00:00' ? addDays(to, -1) : to;
      for (let d = from, k = 0; d <= last && k < 62; d = addDays(d, 1), k++) off.push({ email, date: d });
    }
    let range = rangeOfName(fileName);
    if (!range) {
      const ds = shifts.map((s) => s.date).concat(off.map((o) => o.date)).sort();
      range = ds.length ? { from: ds[0], to: ds[ds.length - 1] } : null;
    }
    return { from: range && range.from, to: range && range.to, people: [...people.values()].sort((a, b) => a.name.localeCompare(b.name)), shifts, off, bad };
  }

  // ------------------------------------------------------------ Portal's schedule
  const localYmd = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? null : ymd(d); };
  const localHm = (iso) => { const d = new Date(iso); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const fullName = (u) => ((u.givenName || '') + ' ' + (u.familyName || '')).trim() || 'User ' + u.userId;

  // GET …/schedules answer → { people: [{ userId, name, givenName, familyName }], days: Map('userId|date' → [shift]) }
  function portalSchedule(j) {
    if (!j || !Array.isArray(j.userSchedules)) throw new Error('Portal\'s schedule answer has no userSchedules');
    const people = [], days = new Map();
    for (const u of j.userSchedules) {
      if (u == null || u.userId == null) continue;
      people.push({ userId: Number(u.userId), name: fullName(u), givenName: u.givenName || '', familyName: u.familyName || '' });
      for (const s of u.schedules || []) {
        if (!s || !s.startTime || !s.endTime) continue;
        const role = (s.roles && s.roles[0]) || {};
        const rt = role.roleType || {};
        const k = Number(u.userId) + '|' + localYmd(s.startTime);
        if (!days.has(k)) days.set(k, []);
        days.get(k).push({ userScheduleId: s.userScheduleId, userScheduleRoleId: role.userScheduleRoleId, roleTypeId: rt.userScheduleRoleTypeId != null ? Number(rt.userScheduleRoleTypeId) : null,
          role: rt.name || '', start: localHm(s.startTime), end: localHm(s.endTime), startTime: s.startTime });
      }
    }
    for (const list of days.values()) list.sort((a, b) => a.start.localeCompare(b.start));
    return { people, days };
  }
  const storeRoles = (j) => ((j && j.roleTypes) || []).filter((r) => r && r.name && r.category !== 'Remote')
    .map((r) => ({ id: Number(r.userScheduleRoleTypeId), name: String(r.name) }));

  // ------------------------------------------------------------ matching
  // Teams "Last, First" → { given, family }; "First Last" also works.
  const splitName = (s) => {
    const t = String(s || '').trim();
    if (t.includes(',')) { const [f, g] = t.split(','); return { family: norm(f), given: norm(g) }; }
    const w = norm(t).split(' ');
    return { family: w.slice(-1)[0] || '', given: w.slice(0, -1).join(' ') };
  };
  /*
    → [{ email, name, userId (null: no match), roleId, auto }] for each Teams person. saved: { email: { userId, roleId } } for this store.
    A saved pick wins while that Portal person still exists; else exact family + given name, else family name + one first name
    starting the other (Matt / Matthew) when only one Portal person fits.
  */
  function matchPeople(teamsPeople, portalPeople, saved, defaultRole) {
    const ids = new Set(portalPeople.map((p) => p.userId));
    return teamsPeople.map((t) => {
      const s = saved && saved[t.email];
      if (s && ids.has(Number(s.userId))) return { email: t.email, name: t.name, userId: Number(s.userId), roleId: s.roleId != null ? Number(s.roleId) : defaultRole(Number(s.userId)), auto: false };
      const n = splitName(t.name);
      let hit = portalPeople.filter((p) => norm(p.familyName) === n.family && norm(p.givenName) === n.given);
      if (hit.length !== 1) {
        const loose = portalPeople.filter((p) => norm(p.familyName) === n.family && n.given && norm(p.givenName)
          && (norm(p.givenName).split(' ')[0].startsWith(n.given.split(' ')[0]) || n.given.split(' ')[0].startsWith(norm(p.givenName).split(' ')[0])));
        hit = hit.length ? hit : loose;
      }
      const userId = hit.length === 1 ? hit[0].userId : null;
      return { email: t.email, name: t.name, userId, roleId: userId != null ? defaultRole(userId) : null, auto: userId != null };
    });
  }
  // Latest Portal shift's role for this person, else a role named Technician, else the first role.
  function defaultRoleFor(portal, roles) {
    const tech = roles.find((r) => norm(r.name) === 'technician') || roles[0];
    return (userId) => {
      let best = null;
      for (const [k, list] of portal.days) if (k.startsWith(userId + '|')) for (const s of list) if (s.roleTypeId != null && (!best || s.startTime > best.startTime)) best = s;
      const byId = best && roles.find((r) => r.id === best.roleTypeId);
      return byId ? byId.id : tech ? tech.id : null;
    };
  }

  // ------------------------------------------------------------ the plan
  /*
    → { from, to, days: [{ userId, name, date, kind, teams, portal, roleId, note }], skipped: [names] }
    kind: 'new' | 'changed' | 'removed' | 'off' | 'same'. Days before `today` are left out.
  */
  function plan(file, portal, matches, roles, today) {
    const from = file.from > today ? file.from : today, to = file.to;
    const roleByName = new Map(roles.map((r) => [norm(r.name), r.id]));
    const roleName = (id) => (roles.find((r) => r.id === id) || {}).name || '';
    const days = [], skipped = [];
    for (const m of matches) {
      if (m.userId == null) { skipped.push(m.name); continue; }
      const mine = file.shifts.filter((s) => s.email === m.email);
      const offs = new Set(file.off.filter((o) => o.email === m.email).map((o) => o.date));
      for (let d = from; d && to && d <= to; d = addDays(d, 1)) {
        const t = mine.filter((s) => s.date === d).sort((a, b) => a.start.localeCompare(b.start));
        const p = portal.days.get(m.userId + '|' + d) || [];
        const notes = [];
        if (t.length > 1) notes.push(t.length + ' shifts in Teams');
        let kind = null, teams = null, roleId = m.roleId;
        if (offs.has(d)) {
          if (t.length) notes.push('Shift and time off in Teams');
          kind = p.length ? 'off' : null;
          if (!p.length && !notes.length) continue;
          kind = kind || 'off';
        } else if (t.length) {
          teams = t[0];
          if (teams.label && roleByName.has(norm(teams.label))) roleId = roleByName.get(norm(teams.label));
          if (!p.length) kind = 'new';
          else if (p.length === 1 && p[0].start === teams.start && p[0].end === teams.end && teams.endDate === d && (p[0].roleTypeId === roleId || norm(p[0].role) === norm(roleName(roleId)))) kind = 'same';
          else kind = 'changed';
        } else if (p.length) kind = 'removed';
        else continue;
        days.push({ userId: m.userId, name: m.name, date: d, kind, teams, portal: p, roleId, role: roleName(roleId), note: notes.join(' · ') });
      }
    }
    return { from, to, days, skipped };
  }
  const changes = (pl) => pl.days.filter((d) => d.kind !== 'same' && !(d.kind === 'off' && !d.portal.length));

  // A day's change → Portal calls, in order.
  function calls(day) {
    const del = { method: 'DELETE', path: '/api/technician/shifts/delete-by-range', body: { userId: day.userId, startDate: day.date, endDate: day.date } };
    if (day.kind === 'off' || day.kind === 'removed') return day.portal.length ? [del] : [];
    if (day.kind === 'same' || !day.teams) return [];
    const startDateTime = day.date + 'T' + day.teams.start + ':00', endDateTime = day.teams.endDate + 'T' + day.teams.end + ':00';
    const create = { method: 'POST', path: '/api/technician/shifts/create', body: { userId: day.userId, roleId: day.roleId, startDateTime, endDateTime } };
    if (day.kind === 'new') return [create];
    if (day.portal.length === 1 && day.portal[0].userScheduleId != null) {
      return [{ method: 'PUT', path: '/api/technician/shifts/update', body: { userScheduleId: day.portal[0].userScheduleId, userScheduleRoleId: day.portal[0].userScheduleRoleId,
        userScheduleRoleTypeId: day.roleId, startDateTime, endDateTime } }];
    }
    return [del, create];
  }
  // Runs every change; a failed day is reported and the rest go on. → { done, failed: [{ day, message }] }
  async function apply(days, api, onStep) {
    let done = 0; const failed = [];
    for (const day of days) {
      try { for (const c of calls(day)) await api(c.method, c.path, c.body); done++; }
      catch (e) { failed.push({ day, message: (e && e.message) || String(e) }); }
      if (onStep) onStep(done + failed.length, days.length);
    }
    return { done, failed };
  }

  // ------------------------------------------------------------ saved matches (this browser, per store)
  const savedFor = (storeId) => { const all = GM_getValue(MATCH_KEY, {}); return (all && all[storeId]) || {}; };
  function save(storeId, matches) {
    const all = GM_getValue(MATCH_KEY, {}) || {};
    const mine = Object.assign({}, all[storeId] || {});
    for (const m of matches) if (m.userId != null) mine[m.email] = { userId: m.userId, roleId: m.roleId };
    all[storeId] = mine;
    GM_setValue(MATCH_KEY, all);
  }

  // ------------------------------------------------------------ UI
  const BTN_ID = 'ae-teams-import', CSS_ID = 'ae-teams-css';
  const CSS = `
  .ae-tm { width:min(1100px, 100%); max-height:calc(100vh - 32px); display:flex; flex-direction:column; padding:24px; font-size:14px; line-height:1.4; }
  .ae-tm.sm { width:min(560px, 100%); }
  .ae-tm h2 { margin:0 0 12px; font-size:20px; font-weight:700; }
  .ae-tm .sg-warn { margin:0 0 12px; padding:10px 12px; border-radius:8px; font-weight:600; background:var(--aui-status-warning-soft, #fff0c0); color:var(--aui-status-on-warning-soft, #3a3000); }
  .ae-tm .drop { border:2px dashed var(--aui-outline, #c6c6ca); border-radius:12px; padding:28px; text-align:center; font-weight:600; color:var(--aui-primary, #8223d2); cursor:pointer; }
  .ae-tm .drop.over { background:var(--aui-primary-soft, #faecff); }
  .ae-tm .err { margin-top:10px; color:var(--aui-status-error, #b91a24); font-weight:600; }
  .ae-tm .scroll { overflow:auto; min-height:0; flex:1; }
  .ae-tm table { width:100%; border-collapse:collapse; font-size:13px; }
  .ae-tm th { text-align:left; font-weight:600; color:var(--aui-on-surface-soft, #5d5e61); padding:6px; border-bottom:1px solid var(--aui-outline-soft, #e6e5ea); white-space:nowrap; }
  .ae-tm th small { display:block; font-weight:400; }
  .ae-tm td { padding:6px; border-bottom:1px solid var(--aui-outline-soft, #f0eff3); vertical-align:top; }
  .ae-tm td.who { font-weight:600; white-space:nowrap; }
  .ae-tm .match td { vertical-align:middle; }
  .ae-tm select { height:34px; border:1px solid var(--aui-outline, #c6c6ca); border-radius:8px; padding:0 8px; font:inherit; min-width:180px; background:var(--ae-card, #fff); color:inherit; }
  .ae-tm select.need { border-color:var(--aui-status-error, #b91a24); }
  .ae-tm .cell { border-radius:8px; padding:5px 7px; font-weight:600; font-size:12px; background:var(--aui-primary-soft, #faecff); white-space:nowrap; }
  .ae-tm .cell span { display:block; font-weight:400; opacity:.75; }
  .ae-tm .cell.new { outline:2px solid var(--aui-primary, #8223d2); }
  .ae-tm .cell.changed { background:var(--aui-status-warning-soft, #fff0c0); outline:2px solid #c9a227; }
  .ae-tm .cell.removed { background:var(--aui-status-error-soft, #ffdad7); outline:2px solid var(--aui-status-error, #b91a24); text-decoration:line-through; }
  .ae-tm .cell.off { background:var(--aui-neutral-soft, #ecebef); }
  .ae-tm .cell.off.clear { outline:2px solid var(--aui-status-error, #b91a24); }
  .ae-tm .cell .c { display:block; color:var(--aui-status-error, #b91a24); font-weight:600; opacity:1; white-space:normal; }
  .ae-tm .legend { display:flex; gap:14px; flex-wrap:wrap; font-weight:600; font-size:13px; margin-bottom:8px; }
  .ae-tm .legend .a { color:var(--aui-primary, #8223d2); } .ae-tm .legend .w { color:#8a6a00; } .ae-tm .legend .x { color:var(--aui-status-error, #b91a24); } .ae-tm .legend .k { color:var(--aui-on-surface-soft, #5d5e61); }
  .ae-tm .wk { display:flex; align-items:center; gap:8px; margin:4px 0 8px; font-weight:600; }
  .ae-tm .wk button { width:32px; height:32px; border-radius:50%; border:1px solid var(--aui-outline, #c6c6ca); background:transparent; cursor:pointer; color:inherit; }
  .ae-tm .wk button:disabled { opacity:.35; cursor:default; }
  .ae-tm .sg-actions { display:flex; gap:8px; justify-content:flex-end; margin-top:14px; }
  `;
  const fmtDay = (s) => new Date(s + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const fmtT = (hm) => { let [hh, mm] = hm.split(':').map(Number); const ap = hh < 12 ? 'a' : 'p'; hh = hh % 12 || 12; return hh + ':' + pad(mm) + ap; };
  const monday = (s) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); };

  function open(trigger) {
    const { h } = AE;
    AE.confirm.css();
    if (!document.getElementById(CSS_ID)) document.head.append(h('style', { id: CSS_ID }, CSS));
    const card = h('div', { class: 'sg sg-card ae-tm sm', role: 'dialog', 'aria-modal': 'true' });
    const close = () => { scrim.remove(); document.removeEventListener('keydown', onKey, true); if (trigger) trigger.focus(); };
    const scrim = h('div', { class: 'sg sg-confirm-scrim' }, card);
    const onKey = (e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); close(); } };
    let busy = false;
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(scrim);
    const warn = (range) => h('div', { class: 'sg-warn' }, 'Replaces the Portal schedule' + (range ? ' for ' + range : ' for these dates') + ' with the Teams schedule.');
    const show = (...kids) => { card.replaceChildren(h('h2', { class: 'ae-head' }, 'Import from Teams'), ...kids.filter((k) => k != null)); };
    const cancel = () => h('button', { type: 'button', class: 'sg-btn sg-lg', onclick: close }, 'Cancel');

    // Step 1: the file.
    function pickStep(error) {
      card.classList.add('sm');
      const input = h('input', { type: 'file', accept: '.xlsx', hidden: true, onchange: () => { const f = input.files[0]; input.value = ''; if (f) take(f); } });
      const drop = h('div', { class: 'drop', role: 'button', tabindex: '0', onclick: () => input.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } } }, 'Drop Shifts schedule export');
      drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
      drop.ondragleave = () => drop.classList.remove('over');
      drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) take(f); };
      show(warn(null), drop, input, error ? h('div', { class: 'err' }, error) : null, h('div', { class: 'sg-actions' }, cancel()));
      drop.focus();
    }
    let ctx = null;
    async function take(f) {
      show(h('div', null, 'Reading ' + f.name + '…'));
      try {
        if (!AE.pullbacks || !AE.pullbacks.readXlsx) throw new Error('The .xlsx reader isn\'t in this build.');
        const buf = await f.arrayBuffer();
        const shiftsRows = await AE.pullbacks.readXlsx(buf, 'Shifts');
        if (!shiftsRows) throw new Error('This isn\'t a Shifts schedule export.');
        const file = parseExport({ Shifts: shiftsRows, 'Time Off': (await AE.pullbacks.readXlsx(buf, 'Time Off')) || [], Members: (await AE.pullbacks.readXlsx(buf, 'Members')) || [] }, f.name);
        if (!file.from || !file.to) throw new Error('No shifts in this file.');
        const p = await AE.profile();
        const storeId = p.storeId;
        const [sched, rt] = await Promise.all([
          AE.api('GET', '/api/technician/' + storeId + '/schedules?fromDate=' + file.from + '&toDate=' + file.to),
          AE.api('GET', '/api/technician/schedule/role-types'),
        ]);
        const portal = portalSchedule(sched), roles = storeRoles(rt);
        if (!roles.length) throw new Error('Portal has no schedule roles for this store.');
        const def = defaultRoleFor(portal, roles);
        const matches = matchPeople(file.people, portal.people, savedFor(storeId), def);
        ctx = { file, portal, roles, matches, storeId, name: f.name };
        if (matches.some((m) => m.userId == null || m.auto)) matchStep(); else reviewStep();
      } catch (e) {
        pickStep((e && e.message) || String(e));
      }
    }

    // Step 2: match people (first import, or someone new).
    function matchStep() {
      card.classList.add('sm');
      const { matches, portal, roles } = ctx;
      const people = portal.people.slice().sort((a, b) => a.name.localeCompare(b.name));
      const rows = matches.map((m) => {
        const who = h('select', { 'aria-label': 'Portal employee for ' + m.name, class: m.userId == null ? 'need' : null, onchange: () => {
          m.userId = who.value === '' ? null : Number(who.value); who.classList.toggle('need', m.userId == null);
          if (m.userId != null && m.roleId == null) { m.roleId = defaultRoleFor(portal, roles)(m.userId); role.value = String(m.roleId); }
        } },
          h('option', { value: '' }, m.userId == null ? 'Select an employee' : 'Don\'t import'), ...people.map((p) => h('option', { value: String(p.userId), selected: p.userId === m.userId }, p.name)));
        const role = h('select', { 'aria-label': 'Role for ' + m.name, style: 'min-width:140px', onchange: () => { m.roleId = Number(role.value); } },
          ...roles.map((r) => h('option', { value: String(r.id), selected: r.id === m.roleId }, r.name)));
        if (m.roleId == null && roles[0]) m.roleId = roles[0].id;
        return h('tr', null, h('td', { class: 'who' }, m.name), h('td', null, who), h('td', null, role));
      });
      card.replaceChildren(h('h2', { class: 'ae-head' }, 'Match employees'),
        h('div', { class: 'scroll' }, h('table', { class: 'match' }, h('tr', null, h('th', null, 'Teams'), h('th', null, 'Portal'), h('th', null, 'Role')), ...rows)),
        h('div', { class: 'sg-actions' }, cancel(), h('button', { type: 'button', class: 'sg-btn sg-lg sg-primary', onclick: () => { for (const m of matches) m.auto = false; save(ctx.storeId, matches); reviewStep(); } }, 'Next')));
    }

    // Step 3: review, a week at a time, then apply.
    function reviewStep() {
      card.classList.remove('sm');
      const { file, portal, roles, matches } = ctx;
      const pl = plan(file, portal, matches, roles, ymd(new Date()));
      const todo = changes(pl);
      const count = (k) => todo.filter((d) => d.kind === k).length;
      const weeks = [];
      for (let w = monday(pl.from); w <= pl.to; w = addDays(w, 7)) weeks.push(w);
      let wi = 0;
      const byKey = new Map(pl.days.map((d) => [d.userId + '|' + d.date, d]));
      const people = matches.filter((m) => m.userId != null);
      const gridBox = h('div', { class: 'scroll' });
      const label = h('span');
      const prev = h('button', { type: 'button', 'aria-label': 'Previous week', onclick: () => { wi--; draw(); } }, '‹');
      const next = h('button', { type: 'button', 'aria-label': 'Next week', onclick: () => { wi++; draw(); } }, '›');
      const cellOf = (m, d) => {
        const day = byKey.get(m.userId + '|' + d);
        const cur = portal.days.get(m.userId + '|' + d) || [];
        if (d < pl.from || d > pl.to) return cur.length ? h('div', { class: 'cell', style: 'opacity:.5' }, fmtT(cur[0].start) + ' - ' + fmtT(cur[0].end), h('span', null, cur[0].role)) : null;
        if (!day) return null;
        const c = day.note ? h('span', { class: 'c' }, day.note) : null;
        if (day.kind === 'off') return h('div', { class: 'cell off' + (day.portal.length ? ' clear' : '') }, 'Off', h('span', null, 'Time off'), c);
        if (day.kind === 'removed') return h('div', { class: 'cell removed' }, fmtT(day.portal[0].start) + ' - ' + fmtT(day.portal[0].end), h('span', null, day.portal[0].role));
        return h('div', { class: 'cell ' + day.kind }, fmtT(day.teams.start) + ' - ' + fmtT(day.teams.end), h('span', null, day.role), c);
      };
      function draw() {
        const w = weeks[wi];
        const ds = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(w, i));
        label.textContent = fmtDay(ds[0]) + ' - ' + fmtDay(ds[6]);
        prev.disabled = wi === 0; next.disabled = wi === weeks.length - 1;
        gridBox.replaceChildren(h('table', null,
          h('tr', null, h('th', null, 'Technician'), ...ds.map((d) => h('th', null, new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short' }), h('small', null, Number(d.slice(5, 7)) + '/' + Number(d.slice(8)))))),
          ...people.map((m) => h('tr', null, h('td', { class: 'who' }, m.name), ...ds.map((d) => h('td', null, cellOf(m, d)))))));
      }
      const legend = h('div', { class: 'legend' },
        count('new') ? h('span', { class: 'a' }, count('new') + ' new') : null,
        count('changed') ? h('span', { class: 'w' }, count('changed') + ' changed') : null,
        count('removed') ? h('span', { class: 'x' }, count('removed') + ' removed') : null,
        count('off') ? h('span', { class: 'k' }, count('off') + ' off') : null,
        !todo.length ? h('span', { class: 'k' }, 'No changes') : null);
      const skipped = pl.skipped.length ? h('div', { class: 'err', style: 'margin:0 0 8px' }, 'Not in Portal: ' + pl.skipped.join(', ')) : null;
      const go = h('button', { type: 'button', class: 'sg-btn sg-lg sg-primary', disabled: !todo.length, onclick: () => run(todo) }, todo.length ? 'Apply ' + todo.length + (todo.length === 1 ? ' change' : ' changes') : 'Apply');
      show(warn(fmtDay(pl.from) + ' - ' + fmtDay(pl.to)), legend, skipped, weeks.length > 1 ? h('div', { class: 'wk' }, prev, label, next) : null, gridBox,
        h('div', { class: 'sg-actions' }, h('button', { type: 'button', class: 'sg-btn sg-lg', onclick: () => matchStep() }, 'Match employees'), h('span', { style: 'flex:1' }), cancel(), go));
      if (weeks.length <= 1) label.remove();
      draw();
    }

    async function run(todo) {
      busy = true;
      const status = h('div', null, 'Updating 0 of ' + todo.length + '…');
      show(status);
      const res = await apply(todo, (m, p, b) => AE.api(m, p, b), (i, n) => { status.textContent = 'Updating ' + i + ' of ' + n + '…'; });
      busy = false;
      AE.track('teamsSchedule');
      refreshPortal();
      if (!res.failed.length) { close(); AE.toast('Schedule updated', res.done + (res.done === 1 ? ' change' : ' changes')); return; }
      show(h('div', { class: 'err', style: 'margin:0 0 10px' }, res.failed.length + ' not updated'),
        h('div', { class: 'scroll' }, h('table', null, ...res.failed.map((f) => h('tr', null, h('td', { class: 'who' }, f.day.name), h('td', null, fmtDay(f.day.date)), h('td', null, f.message))))),
        h('div', { class: 'sg-actions' }, AE.bugLinkEl('Report a bug', { feature: 'teamsSchedule', errors: res.failed.map((f) => f.message).slice(0, 10) }), h('span', { style: 'flex:1' }),
          h('button', { type: 'button', class: 'sg-btn sg-lg sg-primary', onclick: close }, 'Done')));
    }
    pickStep();
  }

  // Portal drops its schedule data when the week changes (keepUnusedDataFor: 0): a week forward and back reloads it.
  function refreshPortal() {
    const nextB = document.querySelector('button[aria-label="Next week"]'), prevB = document.querySelector('button[aria-label="Previous week"]');
    if (!nextB || !prevB) return;
    nextB.click();
    setTimeout(() => { const b = document.querySelector('button[aria-label="Previous week"]'); if (b) b.click(); }, 300);
  }

  // The button, next to Portal's "copy week before" on Technician Assignments.
  function mount() {
    AE.onDom(() => {
      if (!/^\/admin\/my-store\/?$/.test(location.pathname)) return;
      const copy = AE.findButton((t) => /^copy week before$/i.test(t), (b) => b.id === BTN_ID);
      if (!copy) return;
      let btn = document.getElementById(BTN_ID);
      if (!btn) {
        btn = copy.cloneNode(false);
        btn.id = BTN_ID;
        btn.removeAttribute('data-testid');
        btn.textContent = 'Import from Teams';
        btn.style.marginLeft = '8px';
        btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); if (!btn.disabled) open(btn); };
        copy.after(btn);
      }
      if (btn.disabled !== copy.disabled) btn.disabled = copy.disabled;
    });
  }

  return { parseExport, portalSchedule, storeRoles, matchPeople, defaultRoleFor, plan, changes, calls, apply, dateOf, timeOf, rangeOfName, mount, open };
})();
