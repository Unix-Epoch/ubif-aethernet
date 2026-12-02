// Retrace tags and research notes on serials (Dec 2, 2026; src/retrace-tags.js): the admin routes (tag list, label tags, notes, the serial list's
// tags and Tagged filter, the store's Tagged view), Linkpearl's (label answer, tag list, writes, store scoping), and reads before the migration. Local D1, invented data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup, OWNER } from './mobile-helpers.mjs';
import { noteText, tagName } from '../src/retrace-tags.js';

const T = await setup('.wrangler-test-retrace-tags');
const { env, admin, authed, registerPhone, approve } = T;
const RT = '/v1/agents/m/retrace';
const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
const ok = (r, what) => assert.ok(r.status < 300, what + ': ' + r.status + ' ' + JSON.stringify(r.j));
const L1 = '721276-0000141297', L2 = '721276-0000141310', L3 = '721276-0000139985', L326 = '555555-0000000001';

await env.TR.batch([
  env.TR.prepare("INSERT INTO inv_items (store, item, name, category, first_seen, last_seen) VALUES (914, '721276', 'Phone screen', 'Mobility', ?, ?)").bind(ago(100), ago(1)),
  ...[L1, L2, L3].map((l) => env.TR.prepare("INSERT INTO inv_labels (store, label, item, serial_status, wh_type, first_seen, last_seen) VALUES (914, ?, '721276', 'Available', 'Main', ?, ?)").bind(l, ago(100), ago(1))),
  env.TR.prepare("INSERT INTO inv_labels (store, label, item, serial_status, wh_type, first_seen, last_seen) VALUES (326, ?, '555555', 'Available', 'Main', ?, ?)").bind(L326, ago(100), ago(1)),
  env.TR.prepare("INSERT INTO inv_movements (store, label, item, at, kind, source, key, recorded_at) VALUES (914, ?, '721276', ?, 'received', 'history', 'k1', ?)").bind(L1, ago(50), ago(1)),
]);

await test('cleaning', () => {
  assert.equal(tagName('  Ghost   serial \u0007'), 'Ghost serial');
  assert.equal(noteText('a\r\nb\n\n\n\nc\u0000'), 'a\nb\n\nc');
  assert.equal(noteText(5), '');
});

let ghost, mismatch;
await test('admin: tags, label tags, notes', async () => {
  let r = await admin(OWNER, 'GET', '/retrace/tags/914'); ok(r, 'list'); assert.deepEqual(r.j.tags, []);
  r = await admin(OWNER, 'POST', '/retrace/tags/914/new', { name: 'Ghost serial', color: 'amber' }); ok(r, 'new'); ghost = r.j.tag;
  assert.equal(ghost.created, true);
  r = await admin(OWNER, 'POST', '/retrace/tags/914/new', { name: 'ghost SERIAL', color: 'red' }); assert.equal(r.j.tag.id, ghost.id, 'same name, any case: that tag'); assert.equal(r.j.tag.created, false);
  assert.equal((await admin(OWNER, 'POST', '/retrace/tags/914/new', { name: 'x', color: 'pink' })).status, 400);
  assert.equal((await admin(OWNER, 'POST', '/retrace/tags/914/new', { name: '   ', color: 'red' })).status, 400);
  mismatch = (await admin(OWNER, 'POST', '/retrace/tags/914/new', { name: 'Portal mismatch', color: 'red' })).j.tag;
  assert.equal((await admin(OWNER, 'POST', '/retrace/tags/914/' + mismatch.id, { name: 'Ghost Serial' })).status, 409, 'rename onto another tag');

  r = await admin(OWNER, 'POST', `/retrace/label/914/${L1}/tags`, { add: [ghost.id, mismatch.id] }); ok(r, 'tag a label');
  assert.deepEqual(r.j.marks.tags.map((t) => t.name), ['Ghost serial', 'Portal mismatch']);
  assert.equal((await admin(OWNER, 'POST', `/retrace/label/914/${L1}/tags`, { add: [999] })).status, 400, 'unknown tag');
  assert.equal((await admin(OWNER, 'POST', `/retrace/label/914/${L326}/tags`, { add: [ghost.id] })).status, 404, 'a label the store never saw');
  assert.equal((await admin(OWNER, 'POST', `/retrace/label/914/${L1}/tags`, {})).status, 400);
  r = await admin(OWNER, 'POST', `/retrace/label/914/${L1}/notes`, { text: 'Counted in bin B4.\nPart is good stock.' }); ok(r, 'note');
  assert.equal(r.j.marks.notes.length, 1); assert.equal(r.j.marks.notes[0].text, 'Counted in bin B4.\nPart is good stock.'); assert.equal(r.j.marks.notes[0].own, true);
  assert.equal((await admin(OWNER, 'POST', `/retrace/label/914/${L1}/notes`, { text: ' ' })).status, 400);
  r = await admin(OWNER, 'POST', `/retrace/label/914/${L3}/notes`, { text: 'Never received.' }); ok(r, 'note only');

  r = await admin(OWNER, 'GET', `/retrace/label/914/${L1}`); ok(r, 'label');
  assert.equal(r.j.marks.tags.length, 2); assert.equal(r.j.marks.notes.length, 1);

  r = await admin(OWNER, 'GET', '/retrace/serials/914/721276'); ok(r, 'serials');
  assert.equal(r.j.groups.tagged, 2, 'a tag or a note');
  const s1 = r.j.serials.find((s) => s.label === L1); assert.equal(s1.tags.length, 2); assert.equal(s1.notes, 1);
  assert.deepEqual(r.j.serials.find((s) => s.label === L2).tags, []);
  r = await admin(OWNER, 'GET', '/retrace/serials/914/721276?group=tagged'); assert.deepEqual(r.j.serials.map((s) => s.label).sort(), [L1, L3].sort());

  r = await admin(OWNER, 'GET', '/retrace/tagged/914'); ok(r, 'tagged');
  assert.equal(r.j.total, 2); assert.equal(r.j.rows[0].label, L3, 'newest research first');
  assert.equal(r.j.rows[1].note.text, 'Counted in bin B4.\nPart is good stock.'); assert.equal(r.j.rows[1].now, 'Available'); assert.equal(r.j.rows[1].name, 'Phone screen');
  assert.equal(r.j.tags.find((t) => t.id === ghost.id).here, 1);
  r = await admin(OWNER, 'GET', '/retrace/tagged/914?tag=' + mismatch.id); assert.deepEqual(r.j.rows.map((x) => x.label), [L1]);
  assert.equal((await admin(OWNER, 'GET', '/retrace/tagged/326')).j.total, 0, 'another store');

  // someone else can't take down the owner's note; the author can
  const noteId = (await admin(OWNER, 'GET', `/retrace/label/914/${L1}`)).j.marks.notes[0].id;
  await env.TR.prepare("INSERT INTO people (email, name, scope, stores, pages) VALUES ('tech@x.com', 'Tech', 'stores', '[914]', '[\"retrace\"]')").run();
  assert.equal((await admin('tech@x.com', 'POST', `/retrace/label/914/${L1}/notes/${noteId}/remove`)).status, 403);
  assert.equal((await admin('tech@x.com', 'POST', `/retrace/label/326/${L326}/notes`, { text: 'x' })).status, 403, 'not their store');
  r = await admin(OWNER, 'POST', `/retrace/label/914/${L1}/notes/${noteId}/remove`); ok(r, 'remove note'); assert.equal(r.j.marks.notes.length, 0);

  r = await admin(OWNER, 'POST', `/retrace/label/914/${L1}/tags`, { remove: [mismatch.id] }); assert.deepEqual(r.j.marks.tags.map((t) => t.name), ['Ghost serial']);
  r = await admin(OWNER, 'POST', '/retrace/tags/914/' + ghost.id, { name: 'Ghost', color: 'gray' }); ok(r, 'edit');
  assert.equal(r.j.tags.find((t) => t.id === ghost.id).name, 'Ghost');
});

await test('Linkpearl: label answer, tag list, writes', async () => {
  const P = await registerPhone('Counter phone'); await approve(P, [914]);
  let r = await authed(P, `${RT}/label/914/${L1}`); ok(r, 'label');
  assert.deepEqual(r.j.tags.map((t) => t.name), ['Ghost']); assert.deepEqual(r.j.notes, []);
  r = await authed(P, `${RT}/tags?store=914`); ok(r, 'tags'); assert.deepEqual(Object.keys(r.j.tags[0]).sort(), ['color', 'here', 'id', 'name']);
  assert.equal((await authed(P, `${RT}/tags?store=326`)).status, 403);
  r = await authed(P, `${RT}/tags`, { method: 'POST', body: { store: 914, name: 'Checked', color: 'green' } }); ok(r, 'new tag'); const checked = r.j.tag;
  r = await authed(P, `${RT}/label/914/${L2}/tags`, { method: 'POST', body: { add: [checked.id] } }); ok(r, 'tag');
  assert.deepEqual(r.j.tags.map((t) => t.name), ['Checked']);
  r = await authed(P, `${RT}/label/914/${L2}/notes`, { method: 'POST', body: { text: 'Seen in drawer 3.' } }); ok(r, 'note');
  assert.deepEqual(Object.keys(r.j.notes[0]).sort(), ['at', 'by', 'id', 'text']); assert.equal(r.j.notes[0].by, 'Counter phone');
  assert.equal((await authed(P, `${RT}/label/326/${L326}/notes`, { method: 'POST', body: { text: 'x' } })).status, 403, 'not its store');
  assert.equal((await authed(P, `${RT}/label/914/nope/notes`, { method: 'POST', body: { text: 'x' } })).status, 404, 'a label the store never saw');
  assert.equal((await authed(P, `${RT}/items?store=914`, { method: 'POST', body: {} })).status, 404);
  const row = await env.TR.prepare('SELECT by, by_name, store FROM inv_label_notes WHERE label = ?').bind(L2).first();
  assert.equal(row.by, 'device:' + P.id); assert.equal(row.store, 914);
});

await test('removing a tag, and reads before the migration', async () => { try {
  let r = await admin(OWNER, 'POST', '/retrace/tags/914/' + ghost.id + '/remove'); ok(r, 'remove');
  assert.ok(!r.j.tags.some((t) => t.id === ghost.id));
  assert.equal((await env.TR.prepare('SELECT COUNT(*) AS n FROM inv_label_tags WHERE tag = ?').bind(ghost.id).first()).n, 0);
  await env.TR.batch(['inv_label_tags', 'inv_label_notes', 'inv_tags'].map((t) => env.TR.prepare('DROP TABLE ' + t)));
  r = await admin(OWNER, 'GET', '/retrace/serials/914/721276'); ok(r, 'serials without the tables'); assert.equal(r.j.groups.tagged, 0);
  r = await admin(OWNER, 'GET', `/retrace/label/914/${L1}`); ok(r, 'label'); assert.deepEqual(r.j.marks, { tags: [], notes: [] });
  assert.equal((await admin(OWNER, 'GET', '/retrace/tagged/914')).j.total, 0);
  assert.equal((await admin(OWNER, 'POST', `/retrace/label/914/${L1}/notes`, { text: 'x' })).status, 503);
} finally { await T.dispose(); } });
