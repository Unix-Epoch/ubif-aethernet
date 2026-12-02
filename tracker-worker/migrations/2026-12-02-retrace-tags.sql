-- Dec 2, 2026: tags and research notes on serials (labels) in Retrace (src/retrace-tags.js). New tables only, idempotent.
-- Apply: npx wrangler d1 execute aethernet-tracker --remote --file migrations/2026-12-02-retrace-tags.sql
-- Keyed by the label alone, not (store, label): a serial's research follows it to any store. `store` is where it was written.
-- The tag list, shared by every store. color: one of retrace-tags.js COLORS.
CREATE TABLE IF NOT EXISTS inv_tags (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  created_by TEXT, created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_tags_name ON inv_tags (name COLLATE NOCASE);
-- A tag on a label. by: an email (admin site) or 'device:<name>' (Linkpearl).
CREATE TABLE IF NOT EXISTS inv_label_tags (
  label TEXT NOT NULL,
  tag INTEGER NOT NULL,
  store INTEGER,
  by TEXT, at TEXT NOT NULL,
  PRIMARY KEY (label, tag)
);
CREATE INDEX IF NOT EXISTS inv_label_tags_tag ON inv_label_tags (tag);
-- Research notes on a label, oldest kept. by_name: the name shown with the note. removed_at: taken down (kept, not shown).
CREATE TABLE IF NOT EXISTS inv_label_notes (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL,
  store INTEGER,
  text TEXT NOT NULL,
  by TEXT, by_name TEXT, at TEXT NOT NULL,
  removed_at TEXT
);
CREATE INDEX IF NOT EXISTS inv_label_notes_label ON inv_label_notes (label, at);
