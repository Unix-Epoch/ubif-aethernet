-- Dec 6, 2026: who sent a draft PO request (src/po-drafts.js). Adds two columns; run once (SQLite has no ADD COLUMN IF NOT EXISTS).
-- Apply: npx wrangler d1 execute aethernet-tracker --remote --file migrations/2026-12-06-po-request-source.sql
-- source: ai (the AI connector) | admin (the admin site's Top-up tab). signature: the AI agent's own signature (ai only).
ALTER TABLE po_requests ADD COLUMN source TEXT;
ALTER TABLE po_requests ADD COLUMN signature TEXT;
