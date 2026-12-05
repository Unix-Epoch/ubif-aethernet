-- Dec 5, 2026: draft purchase orders that Aethernet makes in Portal (src/po-drafts.js). New tables only, idempotent.
-- Apply: npx wrangler d1 execute aethernet-tracker --remote --file migrations/2026-12-05-po-drafts.sql
-- A request to make or change a draft PO, written by the AI connector and carried out by a store browser with Portal open.
-- kind: create | edit. lines: JSON [{ item, qty }] (edit: qty 0 removes the item). status: pending | working | done | failed | expired.
CREATE TABLE IF NOT EXISTS po_requests (
  id INTEGER PRIMARY KEY,
  store INTEGER NOT NULL,
  kind TEXT NOT NULL,
  po TEXT,
  lines TEXT NOT NULL,
  by TEXT, at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  claimed_until TEXT, claimed_by TEXT,
  result TEXT, done_at TEXT
);
CREATE INDEX IF NOT EXISTS po_requests_store ON po_requests (store, status, at);
-- Draft POs Aethernet made (the Top-up card or a request): the only POs a request may edit.
CREATE TABLE IF NOT EXISTS po_drafts (
  store INTEGER NOT NULL, po TEXT NOT NULL,
  source TEXT, request INTEGER, made_at TEXT NOT NULL,
  PRIMARY KEY (store, po)
);
