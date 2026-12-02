/*
  Retrace tags and research notes on serials (Dec 2, 2026): tags people make (a name and a colour, one list shared by every store) put on a
  label, and dated notes on a label, so what deep research found about a serial is kept and shown wherever it shows. Tables inv_tags,
  inv_label_tags, inv_label_notes (migrations/2026-12-02-retrace-tags.sql). Keyed by the label alone, not (store, label): a serial's research
  follows it to any store. `store` on a row is where it was written; a store's Tagged list is its own labels plus anything written there.

  Shared by the admin site (retrace-admin.js) and Linkpearl (mobile-retrace.js). The routes check the store and that the label was seen there;
  everything here trusts its arguments. Before the migration is applied the reads answer "nothing" (noTable) and the writes fail with 503.
*/
import { httpError, clean } from './http.js';
import { rowNow, nowCols } from './retrace-now.js';

export const COLORS = ['red', 'amber', 'green', 'blue', 'purple', 'gray'];
export const NAME_MAX = 40, NOTE_MAX = 2000, LABEL_TAGS_MAX = 20, TAGS_MAX = 300, NOTES_SHOWN = 100;
const CHUNK = 400;

const noTable = (e) => /no such table/i.test(String(e && e.message));
async function orNone(fn, none) {
  try { return await fn(); } catch (e) { if (noTable(e)) return none; throw e; }
}
async function orFail(fn) {
  try { return await fn(); } catch (e) { if (noTable(e)) throw httpError(503, 'tags are not set up yet'); throw e; }
}

// A tag name: control characters and runs of spaces gone, at most NAME_MAX characters. '' = not a name.
export const tagName = (v) => clean(typeof v === 'string' ? v.replace(/\s+/g, ' ') : v, NAME_MAX);
// A note's text: line breaks kept, other control characters gone, at most NOTE_MAX characters.
export const noteText = (v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, NOTE_MAX) : '');
export const tagIds = (v) => (Array.isArray(v) ? [...new Set(v.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : []);

// Was the label seen at the store (a label row or a movement)? A tag or note goes only on a label the store knows.
export async function labelAt(T, store, label) {
  const r = await T.prepare('SELECT EXISTS (SELECT 1 FROM inv_labels WHERE store = ?1 AND label = ?2) OR EXISTS (SELECT 1 FROM inv_movements WHERE store = ?1 AND label = ?2) AS ok').bind(store, label).first();
  return !!(r && r.ok);
}

// Every tag, A to Z, with how many labels carry it anywhere (n) and among the store's (here, when a store is given).
export async function listTags(T, store) {
  return orNone(async () => {
    const r = await T.prepare(`SELECT t.id, t.name, t.color, COUNT(lt.label) AS n,
        SUM(CASE WHEN lt.label IS NOT NULL AND (lt.store = ?1 OR lt.label IN (SELECT label FROM inv_labels WHERE store = ?1)) THEN 1 ELSE 0 END) AS here
      FROM inv_tags t LEFT JOIN inv_label_tags lt ON lt.tag = t.id GROUP BY t.id ORDER BY t.name COLLATE NOCASE LIMIT ?2`).bind(store == null ? -1 : store, TAGS_MAX).all();
    return r.results.map((t) => ({ id: t.id, name: t.name, color: t.color, n: t.n, here: t.here || 0 }));
  }, []);
}

// labels → Map label → { tags: [{ id, name, color }], notes: n }. Labels with neither are absent.
export async function marksFor(T, labels) {
  const out = new Map(), list = [...new Set(labels.filter(Boolean))];
  if (!list.length) return out;
  await orNone(async () => {
    const stmts = [];
    for (let i = 0; i < list.length; i += CHUNK) {
      const j = JSON.stringify(list.slice(i, i + CHUNK));
      stmts.push(T.prepare(`SELECT lt.label, t.id, t.name, t.color FROM inv_label_tags lt JOIN inv_tags t ON t.id = lt.tag
        WHERE lt.label IN (SELECT value FROM json_each(?)) ORDER BY lt.at, t.id`).bind(j));
      stmts.push(T.prepare('SELECT label, COUNT(*) AS n FROM inv_label_notes WHERE removed_at IS NULL AND label IN (SELECT value FROM json_each(?)) GROUP BY label').bind(j));
    }
    const res = await T.batch(stmts);
    const get = (l) => { let e = out.get(l); if (!e) out.set(l, (e = { tags: [], notes: 0 })); return e; };
    for (let i = 0; i < res.length; i += 2) {
      for (const t of res[i].results) get(t.label).tags.push({ id: t.id, name: t.name, color: t.color });
      for (const n of res[i + 1].results) get(n.label).notes = n.n;
    }
  }, null);
  return out;
}

// One label's tags and notes, newest note first. `own` marks the notes `by` wrote (the admin site lets their author take one down).
export async function labelMarks(T, label, by) {
  return orNone(async () => {
    const [tags, notes] = await T.batch([
      T.prepare('SELECT t.id, t.name, t.color FROM inv_label_tags lt JOIN inv_tags t ON t.id = lt.tag WHERE lt.label = ? ORDER BY lt.at, t.id').bind(label),
      T.prepare('SELECT id, text, by, by_name, at, store FROM inv_label_notes WHERE label = ? AND removed_at IS NULL ORDER BY at DESC, id DESC LIMIT ?').bind(label, NOTES_SHOWN),
    ]);
    return { tags: tags.results, notes: notes.results.map((n) => ({ id: n.id, text: n.text, by: n.by_name || null, at: n.at, store: n.store, own: !!by && n.by === by })) };
  }, { tags: [], notes: [] });
}

// Makes a tag. A name already in the list (any case) answers that tag instead. → { id, name, color, created }
export async function createTag(T, { name, color }, by, at) {
  const n = tagName(name);
  if (!n) throw httpError(400, 'name required');
  if (!COLORS.includes(color)) throw httpError(400, 'color: ' + COLORS.join(', '));
  return orFail(async () => {
    const old = await T.prepare('SELECT id, name, color FROM inv_tags WHERE name = ? COLLATE NOCASE').bind(n).first();
    if (old) return Object.assign(old, { created: false });
    const c = await T.prepare('SELECT COUNT(*) AS n FROM inv_tags').first();
    if (c.n >= TAGS_MAX) throw httpError(400, 'too many tags');
    const r = await T.prepare('INSERT INTO inv_tags (name, color, created_by, created_at) VALUES (?, ?, ?, ?) RETURNING id').bind(n, color, by || null, at).first();
    return { id: r.id, name: n, color, created: true };
  });
}

// Renames or recolours a tag (every label carrying it follows). 409 when the new name is another tag's.
export async function editTag(T, id, { name, color }) {
  const sets = [], args = [];
  if (name !== undefined) { const n = tagName(name); if (!n) throw httpError(400, 'name required'); sets.push('name = ?'); args.push(n); }
  if (color !== undefined) { if (!COLORS.includes(color)) throw httpError(400, 'color: ' + COLORS.join(', ')); sets.push('color = ?'); args.push(color); }
  if (!sets.length) throw httpError(400, 'name or color required');
  return orFail(async () => {
    if (name !== undefined) {
      const clash = await T.prepare('SELECT id FROM inv_tags WHERE name = ? COLLATE NOCASE AND id <> ?').bind(tagName(name), id).first();
      if (clash) throw httpError(409, 'a tag with that name already exists');
    }
    const r = await T.prepare(`UPDATE inv_tags SET ${sets.join(', ')} WHERE id = ?`).bind(...args, id).run();
    if (!r.meta.changes) throw httpError(404, 'no such tag');
  });
}

// Takes a tag off the list and off every label. Notes stay.
export async function removeTag(T, id) {
  return orFail(async () => {
    const [, r] = await T.batch([T.prepare('DELETE FROM inv_label_tags WHERE tag = ?').bind(id), T.prepare('DELETE FROM inv_tags WHERE id = ?').bind(id)]);
    if (!r.meta.changes) throw httpError(404, 'no such tag');
  });
}

// Puts tags on a label and takes others off. Unknown tag ids are 400; at most LABEL_TAGS_MAX on one label.
export async function setLabelTags(T, label, store, { add, remove }, by, at) {
  const a = tagIds(add), r = tagIds(remove).filter((x) => !a.includes(x));
  if (!a.length && !r.length) throw httpError(400, 'add or remove: tag ids');
  return orFail(async () => {
    if (a.length) {
      const known = await T.prepare('SELECT COUNT(*) AS n FROM inv_tags WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(a)).first();
      if (known.n !== a.length) throw httpError(400, 'no such tag');
      const has = await T.prepare('SELECT COUNT(*) AS n FROM inv_label_tags WHERE label = ? AND tag NOT IN (SELECT value FROM json_each(?)) AND tag NOT IN (SELECT value FROM json_each(?))')
        .bind(label, JSON.stringify(a), JSON.stringify(r)).first();
      if (has.n + a.length > LABEL_TAGS_MAX) throw httpError(400, 'at most ' + LABEL_TAGS_MAX + ' tags on a label');
    }
    const stmts = [];
    if (r.length) stmts.push(T.prepare('DELETE FROM inv_label_tags WHERE label = ? AND tag IN (SELECT value FROM json_each(?))').bind(label, JSON.stringify(r)));
    for (const t of a) stmts.push(T.prepare('INSERT OR IGNORE INTO inv_label_tags (label, tag, store, by, at) VALUES (?, ?, ?, ?, ?)').bind(label, t, store, by || null, at));
    await T.batch(stmts);
  });
}

export async function addNote(T, label, store, text, by, byName, at) {
  const t = noteText(text);
  if (!t) throw httpError(400, 'text required');
  return orFail(() => T.prepare('INSERT INTO inv_label_notes (label, store, text, by, by_name, at) VALUES (?, ?, ?, ?, ?, ?)').bind(label, store, t, by || null, byName || null, at).run());
}

// Takes a note down (kept, marked removed). Only its author, or a developer (any = true).
export async function removeNote(T, label, id, by, any, at) {
  return orFail(async () => {
    const n = await T.prepare('SELECT by FROM inv_label_notes WHERE id = ? AND label = ? AND removed_at IS NULL').bind(id, label).first();
    if (!n) throw httpError(404, 'no such note');
    if (!any && n.by !== by) throw httpError(403, 'only its author can remove a note');
    await T.prepare('UPDATE inv_label_notes SET removed_at = ? WHERE id = ?').bind(at, id).run();
  });
}

/*
  The store's Tagged list: every label with a tag or a note that is the store's (a label row there) or was tagged / noted there, newest
  research first. tag: only labels carrying it. → { store, tags (listTags), total, rows: [{ label, item, name, now, group, tags, note: { text, by, at } | null, at }] }
*/
export async function taggedView(T, store, { tag = null, limit = 200, offset = 0 } = {}) {
  const tags = await listTags(T, store);
  const empty = { store, tags, total: 0, untagged: 0, rows: [] };
  return orNone(async () => {
    const keys = (await T.prepare(`SELECT label, MAX(at) AS at FROM (
          SELECT label, at FROM inv_label_tags WHERE ${tag ? 'tag = ?2' : '1 = 1'}
          UNION ALL SELECT label, at FROM inv_label_notes WHERE removed_at IS NULL ${tag ? 'AND label IN (SELECT label FROM inv_label_tags WHERE tag = ?2)' : ''}) x
        WHERE x.label IN (SELECT label FROM inv_labels WHERE store = ?1)
          OR x.label IN (SELECT label FROM inv_label_tags WHERE store = ?1) OR x.label IN (SELECT label FROM inv_label_notes WHERE store = ?1 AND removed_at IS NULL)
        GROUP BY label ORDER BY at DESC, label`).bind(...(tag ? [store, tag] : [store])).all()).results;
    const page = keys.slice(offset, offset + limit);
    if (!page.length) return Object.assign(empty, { total: keys.length });
    const j = JSON.stringify(page.map((k) => k.label));
    const [labs, notes] = await T.batch([
      T.prepare(`SELECT l.label, l.item, l.serial_status, l.wh_type, l.last_seen, COALESCE(i.name, l.product) AS name, ${nowCols('l')} FROM inv_labels l LEFT JOIN inv_items i ON i.store = l.store AND i.item = l.item
        WHERE l.store = ? AND l.label IN (SELECT value FROM json_each(?))`).bind(store, j),
      T.prepare(`SELECT label, text, by_name, at FROM (SELECT label, text, by_name, at, ROW_NUMBER() OVER (PARTITION BY label ORDER BY at DESC, id DESC) AS rn
        FROM inv_label_notes WHERE removed_at IS NULL AND label IN (SELECT value FROM json_each(?))) WHERE rn = 1`).bind(j),
    ]);
    const lab = new Map(labs.results.map((l) => [l.label, l])), note = new Map(notes.results.map((n) => [n.label, n]));
    const marks = await marksFor(T, page.map((k) => k.label));
    return Object.assign(empty, { total: keys.length, rows: page.map((k) => {
      const l = lab.get(k.label), n = note.get(k.label);
      const [now, group] = l ? rowNow(l) : [null, null];
      return { label: k.label, item: (l && l.item) || null, name: (l && l.name) || null, now, group, tags: (marks.get(k.label) || { tags: [] }).tags,
        note: n ? { text: n.text, by: n.by_name || null, at: n.at } : null, at: k.at };
    }) });
  }, empty);
}
