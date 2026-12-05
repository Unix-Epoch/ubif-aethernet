// Import from Teams (src/61-teams-schedule.js): the Shifts export reader, matching people, the plan and the Portal calls it makes.
// Fake data only. node test-client/teams-schedule.mjs
import fs from 'fs';
import vm from 'vm';
import strict from 'assert/strict';

const plain = (x) => JSON.parse(JSON.stringify(x));
const assert = Object.assign((...a) => strict(...a), strict, { deepEqual: (a, b, m) => strict.deepEqual(plain(a), plain(b), m) });

const gm = {};
const AE = { shard() {} };
const ctx = vm.createContext({ AE, TextEncoder, TextDecoder, DecompressionStream, Response, Blob, GM_getValue: (k, d) => (k in gm ? gm[k] : d), GM_setValue: (k, v) => { gm[k] = v; } });
for (const f of ['66-pullbacks.js', '61-teams-schedule.js']) vm.runInContext(fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8'), ctx);
const T = AE.teamsSchedule, P = AE.pullbacks;
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok', name); };

const HEAD = ['Member', 'Work Email', 'Group', 'Start Date', 'Start Time', 'End Date', 'End Time', 'Theme Color', 'Custom Label', 'Unpaid Break (minutes)', 'Notes', 'Shared'];
const OFF_HEAD = ['Member', 'Work Email', 'Start Date', 'Start Time', 'End Date', 'End Time', 'Time Off Reason', 'Theme Color', 'Notes', 'Shared'];
const shift = (who, email, d, s, e, extra = {}) => [who, email, 'Members', d, s, extra.endDate || d, e, '2. Blue', extra.label || null, null, null, extra.shared || '1. Shared'];
const FILE = 'ScheduleImportFormat_2026-12-07_TO_2026-12-13_TEAM_x.xlsx';

await test('xlsx: a sheet by name, and null for a sheet the file lacks', async () => {
  const bytes = P.writeXlsx([HEAD, shift('Rivera, Alex', 'a@x.test', '12/7/2026', '10:00', '19:00')], [], 'Shifts');
  const rows = await P.readXlsx(bytes, 'Shifts');
  assert.equal(rows[1][0], 'Rivera, Alex');
  assert.equal(await P.readXlsx(bytes, 'Time Off'), null);
  assert.equal((await P.readXlsx(bytes))[0][0], 'Member');
});

await test('export: shared rows only, text and Excel dates and times, time off days, the file name range', async () => {
  const f = T.parseExport({
    Shifts: [HEAD,
      shift('Rivera, Alex', 'A@X.test', '12/7/2026', '10:00', '19:00'),
      shift('Rivera, Alex', 'a@x.test', 46364, 0.5, 0.8333333333),
      shift('Tran , Kim', 'k@x.test', '12/8/2026', '7:30 PM', '23:00'),
      shift('Lee, Sam', 's@x.test', '12/9/2026', '10:00', '19:00', { shared: '2. Not shared' }),
      shift('Bad, Row', 'b@x.test', 'soon', '10:00', '19:00'),
    ],
    'Time Off': [OFF_HEAD,
      ['Tran, Kim', 'k@x.test', '12/10/2026', '00:00', '12/12/2026', '00:00', 'Off', null, null, '1. Shared'],
      ['Rivera, Alex', 'a@x.test', '12/11/2026', '09:00', '12/11/2026', '11:00', 'Off', null, null, '1. Shared'],
    ],
    Members: [['Member', 'Work Email'], ['Quinn , Pat', 'p@x.test'], ['Rivera, Alex', 'a@x.test']],
  }, FILE);
  assert.equal(f.from, '2026-12-07'); assert.equal(f.to, '2026-12-13'); assert.equal(f.bad, 1);
  assert.deepEqual(f.shifts.map((s) => [s.email, s.date, s.start, s.end]), [
    ['a@x.test', '2026-12-07', '10:00', '19:00'], ['a@x.test', '2026-12-08', '12:00', '20:00'], ['k@x.test', '2026-12-08', '19:30', '23:00']]);
  assert.deepEqual(f.off.map((o) => o.email + ' ' + o.date), ['k@x.test 2026-12-10', 'k@x.test 2026-12-11', 'a@x.test 2026-12-11']);
  assert.deepEqual(f.people.map((p) => p.name), ['Quinn, Pat', 'Rivera, Alex', 'Tran, Kim']);
  assert.equal(T.parseExport({ Shifts: [HEAD, shift('A, B', 'ab@x.test', '12/2/2026', '10:00', '11:00')] }, 'mine.xlsx').from, '2026-12-02');
});

// Portal's schedule answer with local times (the test runs in the machine's zone, as Portal's page does).
const iso = (d, hm) => new Date(d + 'T' + hm + ':00').toISOString();
const sched = (userId, givenName, familyName, shifts) => ({ userId, givenName, familyName, pictureUrl: null,
  schedules: shifts.map(([id, d, s, e, role, roleId]) => ({ userScheduleId: id, startTime: iso(d, s), endTime: iso(d, e), roles: [{ userScheduleRoleId: id * 10, roleType: { userScheduleRoleTypeId: roleId, name: role } }] })) });
const ROLES = T.storeRoles({ roleTypes: [{ userScheduleRoleTypeId: 1, name: 'Technician', category: 'Store' }, { userScheduleRoleTypeId: 2, name: 'Store Manager', category: 'Store' }, { userScheduleRoleTypeId: 3, name: 'Remote Tech', category: 'Remote' }] });

await test('roles: Remote ones are left out; matching by name, loose first names, saved picks, ambiguity', async () => {
  assert.deepEqual(ROLES.map((r) => r.name), ['Technician', 'Store Manager']);
  const portal = T.portalSchedule({ userSchedules: [sched(11, 'Alex', 'Rivera', [[1, '2026-12-01', '10:00', '19:00', 'Store Manager', 2]]), sched(12, 'Kimberly', 'Tran', []),
    sched(13, 'Jo', 'Smith', []), sched(14, 'Jordan', 'Smith', []), sched(15, 'Sam', 'Lee', [])] });
  const def = T.defaultRoleFor(portal, ROLES);
  const m = T.matchPeople([{ email: 'a', name: 'Rivera, Alex' }, { email: 'k', name: 'Tran, Kim' }, { email: 'j', name: 'Smith, Jo' }, { email: 'q', name: 'Smith, J' }, { email: 'z', name: 'Nobody, Here' }, { email: 's', name: 'Lee, Samuel' }],
    portal.people, { s: { userId: 15, roleId: 2 } }, def);
  assert.deepEqual(m.map((x) => [x.email, x.userId, x.roleId, x.auto]), [['a', 11, 2, true], ['k', 12, 1, true], ['j', 13, 1, true], ['q', null, null, false], ['z', null, null, false], ['s', 15, 2, false]]);
});

await test('plan: new, same, changed, two Portal shifts, removed, off, split shifts, label role, past days, people not matched', async () => {
  const file = T.parseExport({
    Shifts: [HEAD,
      shift('Rivera, Alex', 'a', '12/7/2026', '10:00', '19:00'),
      shift('Rivera, Alex', 'a', '12/8/2026', '10:00', '19:00'),
      shift('Rivera, Alex', 'a', '12/9/2026', '11:00', '19:00'),
      shift('Rivera, Alex', 'a', '12/10/2026', '12:00', '20:00', { label: 'store manager' }),
      shift('Rivera, Alex', 'a', '12/12/2026', '10:00', '13:00'), shift('Rivera, Alex', 'a', '12/12/2026', '15:00', '19:00'),
      shift('Tran, Kim', 'k', '12/9/2026', '10:00', '19:00'),
      shift('Lee, Sam', 's', '12/9/2026', '10:00', '19:00'),
    ],
    'Time Off': [OFF_HEAD, ['Tran, Kim', 'k', '12/10/2026', '00:00', '12/10/2026', '23:59', 'Off', null, null, '1. Shared'],
      ['Tran, Kim', 'k', '12/9/2026', '00:00', '12/10/2026', '00:00', 'Off', null, null, '1. Shared']],
  }, FILE);
  const portal = T.portalSchedule({ userSchedules: [
    sched(11, 'Alex', 'Rivera', [[1, '2026-12-08', '10:00', '19:00', 'Technician', 1], [2, '2026-12-09', '10:00', '19:00', 'Technician', 1],
      [3, '2026-12-10', '12:00', '20:00', 'Technician', 1], [4, '2026-12-11', '10:00', '19:00', 'Technician', 1], [5, '2026-12-13', '09:00', '12:00', 'Technician', 1], [6, '2026-12-13', '13:00', '17:00', 'Technician', 1]]),
    sched(12, 'Kim', 'Tran', [[7, '2026-12-10', '10:00', '19:00', 'Technician', 1]]) ] });
  const matches = [{ email: 'a', name: 'Rivera, Alex', userId: 11, roleId: 1 }, { email: 'k', name: 'Tran, Kim', userId: 12, roleId: 1 }, { email: 's', name: 'Lee, Sam', userId: null, roleId: null }];
  const pl = T.plan(file, portal, matches, ROLES, '2026-12-08');
  const brief = pl.days.map((d) => [d.userId, d.date.slice(8), d.kind, d.note]);
  assert.deepEqual(brief, [
    [11, '08', 'same', ''], [11, '09', 'changed', ''], [11, '10', 'changed', ''], [11, '11', 'removed', ''], [11, '12', 'new', '2 shifts in Teams'], [11, '13', 'removed', ''],
    [12, '09', 'off', 'Shift and time off in Teams'], [12, '10', 'off', ''],
  ]);
  assert.deepEqual(pl.skipped, ['Lee, Sam']);
  assert.equal(pl.from, '2026-12-08');
  const todo = T.changes(pl);
  assert.deepEqual(todo.map((d) => d.date.slice(8) + d.kind), ['09changed', '10changed', '11removed', '12new', '13removed', '10off']);
  const c = (date, uid) => T.calls(pl.days.find((d) => d.date === date && d.userId === uid));
  assert.deepEqual(c('2026-12-09', 11), [{ method: 'PUT', path: '/api/technician/shifts/update', body: { userScheduleId: 2, userScheduleRoleId: 20, userScheduleRoleTypeId: 1, startDateTime: '2026-12-09T11:00:00', endDateTime: '2026-12-09T19:00:00' } }]);
  assert.equal(c('2026-12-10', 11)[0].body.userScheduleRoleTypeId, 2, 'Custom Label picks the role');
  assert.deepEqual(c('2026-12-12', 11), [{ method: 'POST', path: '/api/technician/shifts/create', body: { userId: 11, roleId: 1, startDateTime: '2026-12-12T10:00:00', endDateTime: '2026-12-12T13:00:00' } }]);
  const del = (uid, d) => ({ method: 'DELETE', path: '/api/technician/shifts/delete-by-range', body: { userId: uid, startDate: d, endDate: d } });
  assert.deepEqual(c('2026-12-11', 11), [del(11, '2026-12-11')]);
  assert.deepEqual(c('2026-12-13', 11), [del(11, '2026-12-13')]);
  assert.deepEqual(c('2026-12-10', 12), [del(12, '2026-12-10')]);
  assert.deepEqual(c('2026-12-09', 12), [], 'off with nothing in Portal makes no call');
  assert.deepEqual(c('2026-12-08', 11), []);
  // Two Portal shifts on a changed day → cleared, then created.
  const two = { userId: 11, date: '2026-12-13', kind: 'changed', roleId: 1, teams: { start: '10:00', end: '19:00', endDate: '2026-12-13' }, portal: [{ userScheduleId: 5 }, { userScheduleId: 6 }] };
  assert.deepEqual(T.calls(two).map((x) => x.method), ['DELETE', 'POST']);
});

await test('apply: a failed day is reported and the rest still run', async () => {
  const sent = [];
  const days = [{ userId: 1, date: '2026-12-08', kind: 'removed', portal: [{}] }, { userId: 2, date: '2026-12-08', kind: 'removed', portal: [{}] }, { userId: 3, date: '2026-12-08', kind: 'removed', portal: [{}] }];
  const res = await T.apply(days, async (m, p, b) => { sent.push(b.userId); if (b.userId === 2) throw new Error('HTTP 500'); });
  assert.deepEqual(sent, [1, 2, 3]); assert.equal(res.done, 2); assert.equal(res.failed[0].message, 'HTTP 500');
});

await test('Portal answer without userSchedules is refused', async () => {
  assert.throws(() => T.portalSchedule({}), /userSchedules/);
});

console.log(n + ' tests passed');
