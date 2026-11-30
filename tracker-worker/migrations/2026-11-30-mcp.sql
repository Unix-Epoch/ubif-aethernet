-- Nov 30, 2026: the Aethernet connector (mcp-worker/), a read-only MCP server for AI clients. Additive only: new tables and views.
-- Apply BEFORE the first deploy of mcp-worker:
--   cd tracker-worker && npx wrangler d1 execute aethernet-tracker --remote --file=migrations/2026-11-30-mcp.sql

-- OAuth 2.1 (mcp-worker/src/oauth.js). Clients register themselves (RFC 7591, public clients with PKCE); codes and tokens are stored as sha256 hashes.
CREATE TABLE IF NOT EXISTS mcp_clients (
  id TEXT PRIMARY KEY,                 -- client_id handed to the AI client
  name TEXT NOT NULL,                  -- client_name as registered (shown on the consent page)
  redirect_uris TEXT NOT NULL,         -- JSON array, matched exactly
  created_at TEXT NOT NULL, last_used_at TEXT
);
CREATE TABLE IF NOT EXISTS mcp_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL, email TEXT NOT NULL, scope TEXT NOT NULL,
  redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL,   -- PKCE S256 code_challenge
  expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_tokens (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  client_id TEXT NOT NULL, email TEXT NOT NULL, scope TEXT NOT NULL,
  expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_tokens_client ON mcp_tokens (client_id);
CREATE INDEX IF NOT EXISTS mcp_tokens_email ON mcp_tokens (email);

-- What the connector's owner-only SQL tool may read (mcp-worker/src/sql.js VIEWS lists the same views and columns; a test checks they match).
-- Plain columns only: no sealed card / snapshot, no IMEI or OEM serial, no key, people, token or log table.
CREATE VIEW IF NOT EXISTS mcp_workorders AS SELECT store, wo, store_name, status_id, status_name, program_name, device, created_at, api_updated_at AS updated_at,
  is_open, closed_at, closed_reason, cart_total, cart_paid, cart_due, cart_value, last_cart_value, service_outcome, sold_at, issues, attention,
  json_extract(plain, '$.workorder.bin') AS bin, json_extract(plain, '$.workorder.nextUpdate') AS next_update, json_extract(plain, '$.workorder.slaEndTime') AS sla_end,
  json_extract(plain, '$.workorder.rfpAt') AS rfp_at, json_extract(plain, '$.notes.total') AS notes_total, last_detail_at FROM workorders;
CREATE VIEW IF NOT EXISTS mcp_status_periods AS SELECT store, wo, status_id, start_at, end_at FROM status_periods;
CREATE VIEW IF NOT EXISTS mcp_wo_changes AS SELECT store, wo, changed_at, field, old AS old_value, new AS new_value FROM changes;
CREATE VIEW IF NOT EXISTS mcp_statuses AS SELECT id, name FROM statuses;
CREATE VIEW IF NOT EXISTS mcp_sales AS SELECT store, sale_id, wo, sale_day, sale_at, type, total, partner_credits, paid, completed_by, program, device, items, source FROM sales;
CREATE VIEW IF NOT EXISTS mcp_sales_days AS SELECT store, day, source, synced_at, count, total FROM sales_days;
CREATE VIEW IF NOT EXISTS mcp_rfp_periods AS SELECT store, wo, start_at, end_at, value FROM rfp_periods;
CREATE VIEW IF NOT EXISTS mcp_daily_metrics AS SELECT store, day, metric, value, source, updated_at FROM daily_metrics;
CREATE VIEW IF NOT EXISTS mcp_scans AS SELECT store, at, open_count, new_count, changed_count, need_count FROM scans;
CREATE VIEW IF NOT EXISTS mcp_inv_items AS SELECT store, item, name, category, qty, first_seen, last_seen, changed_at FROM inv_items;
CREATE VIEW IF NOT EXISTS mcp_inv_labels AS SELECT store, label, item, product, serial_status, consignment, wh_type, wh_id, cost, po, wo, sales_order, arrival, vendor,
  first_seen, last_seen, last_change_at FROM inv_labels;
CREATE VIEW IF NOT EXISTS mcp_inv_movements AS SELECT id, store, label, item, at, kind, raw_status, raw_event, ref_type, ref_id, ref_line, from_wh, to_wh, user_name, source, detail, recorded_at FROM inv_movements;
CREATE VIEW IF NOT EXISTS mcp_inv_docs AS SELECT store, type, id, status, at, counterpart, data, first_seen, updated_at FROM inv_docs;
CREATE VIEW IF NOT EXISTS mcp_inv_doc_events AS SELECT store, type, id, at, field, old AS old_value, new AS new_value, by_source FROM inv_doc_events;
CREATE VIEW IF NOT EXISTS mcp_inv_so_wo AS SELECT store, sales_order, wo, source, updated_at FROM inv_so_wo;
CREATE VIEW IF NOT EXISTS mcp_inv_wo_parts AS SELECT store, wo, line, label, item, sku, name, quantity, price, serial_status, line_type, sales_order, sold_at FROM inv_wo_parts;
CREATE VIEW IF NOT EXISTS mcp_inv_item_source AS SELECT item, COALESCE(manual, auto) AS source, manual IS NOT NULL AS is_manual, conflict FROM inv_item_source;
