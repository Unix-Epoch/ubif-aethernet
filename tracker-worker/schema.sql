-- Work order tracker (database "aethernet-tracker"). Every WO row carries its store.
-- Customer data only ever arrives sealed (src/crypto.js) · everything in plain columns is safe to read.

CREATE TABLE IF NOT EXISTS master_key (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  public_jwk TEXT NOT NULL,
  created_by TEXT, created_at TEXT
);
CREATE TABLE IF NOT EXISTS store_keys (
  store INTEGER PRIMARY KEY,
  public_jwk TEXT NOT NULL,
  wrapped_private TEXT NOT NULL,       -- sealed to the master public key
  created_at TEXT
);
-- Who can search (admin site, behind Cloudflare Access). scope 'all' = every store.
CREATE TABLE IF NOT EXISTS people (
  email TEXT PRIMARY KEY,
  name TEXT,
  scope TEXT NOT NULL CHECK (scope IN ('all', 'stores')),
  stores TEXT NOT NULL DEFAULT '[]',   -- JSON [914, ...] when scope = 'stores'
  added_by TEXT, added_at TEXT, last_seen_at TEXT,
  -- Oct 17, 2026: per-person access (admin-worker gate, tracker-worker/src/access.js). Owners (TRACKER_OWNERS) bypass all of it.
  pages TEXT NOT NULL DEFAULT '["wos"]',   -- JSON page ids: wos sales metrics data usage reports auto stores
  details INTEGER NOT NULL DEFAULT 0,      -- 1 = may open sealed customer details (gets key copies) · 0 = sealed fields stripped
  review INTEGER NOT NULL DEFAULT 0,       -- 1 = carried over by the access migration, an owner should trim it
  updated_by TEXT, updated_at TEXT
);
-- A person's copies of keys, locked with their passphrase (or a one-time invite code).
CREATE TABLE IF NOT EXISTS person_keys (
  email TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('master', 'store')),
  store INTEGER NOT NULL DEFAULT 0,
  salt TEXT NOT NULL, rounds INTEGER NOT NULL, wrapped TEXT NOT NULL,
  invite INTEGER NOT NULL DEFAULT 0,   -- 1 = locked with an invite code, not their passphrase yet
  created_by TEXT, created_at TEXT,
  PRIMARY KEY (email, kind, store)
);

CREATE TABLE IF NOT EXISTS workorders (
  store INTEGER NOT NULL,
  wo INTEGER NOT NULL,
  store_name TEXT,
  status_id INTEGER, status_name TEXT,
  program_id INTEGER, program_name TEXT,
  device TEXT,                         -- model only (no IMEI/serial)
  created_at TEXT, api_updated_at TEXT,
  is_open INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT, last_list_seen_at TEXT, missing_since TEXT,   -- last_list_seen_at: last time the list changed it (not every scan)
  last_detail_at TEXT, last_hash TEXT,
  claimed_until TEXT,                  -- a browser is fetching this WO's detail (others skip it)
  closed_at TEXT, closed_reason TEXT,
  cart_total REAL, cart_paid REAL, cart_due REAL,
  cart_value REAL,                     -- cart lines pre-tax, Partner Credit Tax Exempt (PCEXEMPT) ignored
  service_outcome TEXT,                -- Portal's outcome: Completed / Incomplete / Declined / No issue found (RFP complete vs incomplete)
  gone_seen_at TEXT,                   -- Portal's first 404 for it (closed only after a second one)
  last_cart_value REAL, last_cart_tax REAL,  -- last non-empty cart (Portal empties it at sale): value before tax, partner credits ignored · its tax
  sold_at TEXT,                        -- when it reached Sale complete (status history)
  plain TEXT,                          -- latest plain part (JSON)
  card TEXT,                           -- sealed search card: name, phones, emails, IMEI/serial, claim
  issues TEXT,                         -- JSON list of Portal's issue names (deviceIssues); NULL = not sent yet
  attention TEXT,                      -- Portal's attentionState when warning / urgent, else NULL
  PRIMARY KEY (store, wo)
);
CREATE INDEX IF NOT EXISTS wo_open ON workorders (store, is_open, status_id);
CREATE INDEX IF NOT EXISTS wo_updated ON workorders (api_updated_at);

CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY,
  store INTEGER NOT NULL, wo INTEGER NOT NULL,
  fetched_at TEXT NOT NULL, trigger TEXT, by_name TEXT,
  hash TEXT NOT NULL,
  plain TEXT,                          -- JSON
  sealed TEXT                          -- the whole detail (workorder, audit trail, customer, notes, cart), sealed
);
CREATE INDEX IF NOT EXISTS snap_wo ON snapshots (store, wo, id);
CREATE INDEX IF NOT EXISTS snap_at ON snapshots (fetched_at);

-- Field-level changes in the plain part (sealed parts are compared after unlocking).
CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY,
  store INTEGER NOT NULL, wo INTEGER NOT NULL,
  changed_at TEXT NOT NULL, field TEXT NOT NULL, old TEXT, new TEXT,
  snapshot_id INTEGER
);
CREATE INDEX IF NOT EXISTS chg_wo ON changes (store, wo, id);
CREATE INDEX IF NOT EXISTS chg_at ON changes (changed_at);

CREATE TABLE IF NOT EXISTS scans (
  id INTEGER PRIMARY KEY,
  store INTEGER NOT NULL, at TEXT NOT NULL, by_name TEXT,
  open_count INTEGER, new_count INTEGER, changed_count INTEGER, need_count INTEGER, note TEXT
);
CREATE INDEX IF NOT EXISTS scans_store ON scans (store, id);

-- Who looked at what on the admin site.
CREATE TABLE IF NOT EXISTS access_log (
  id INTEGER PRIMARY KEY,
  email TEXT, action TEXT, store INTEGER, wo INTEGER, detail TEXT, at TEXT
);
CREATE INDEX IF NOT EXISTS log_at ON access_log (at);

-- Daily sales. Portal's sales history (authoritative) per store · days without it are
-- estimated from work orders that reached Sale complete (their last cart before checkout).
CREATE TABLE IF NOT EXISTS sales (
  store INTEGER NOT NULL,
  sale_id TEXT NOT NULL,
  wo INTEGER,                          -- NULL for a sale without a work order (quick sale)
  sale_day TEXT NOT NULL,              -- the store's local business day (YYYY-MM-DD)
  sale_at TEXT,                        -- Portal's saleCompleteDateTime (UTC)
  type TEXT,                           -- Sale / Return
  total REAL, partner_credits REAL, paid REAL,
  completed_by TEXT,                   -- staff member (not a customer)
  program TEXT, device TEXT,
  items TEXT,                          -- JSON: the WO's last cart lines before checkout (Portal empties carts at sale)
  card TEXT,                           -- sealed: customer id + name
  source TEXT NOT NULL,                -- portal | mac
  hash TEXT, seen_at TEXT,
  PRIMARY KEY (store, sale_id)
);
CREATE INDEX IF NOT EXISTS sales_day ON sales (store, sale_day);
-- Which days have Portal's own list (so the rest can be estimated).
CREATE TABLE IF NOT EXISTS sales_days (
  store INTEGER NOT NULL, day TEXT NOT NULL,
  source TEXT NOT NULL, synced_at TEXT, count INTEGER, total REAL,
  PRIMARY KEY (store, day)
);
-- For estimates: each WO's last non-empty cart (value before tax, partner credits ignored + its tax) and
-- when it reached Sale complete (from its status history).
-- Oct 12, 2026: per-store settings set by managers in Aethernet (first: the store's general managers, for
-- Tactician's sales per labor hour · Store setup will set it too).
CREATE TABLE IF NOT EXISTS store_settings (
  store INTEGER NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
  updated_by TEXT, updated_at TEXT,
  PRIMARY KEY (store, key)
);
-- Oct 12, 2026: when each WO sat on the RFP table (Ready for pickup) and its value then, for
-- Tactician's "if every RFP device were picked up" (the RFP table's value at the end of any day).
CREATE TABLE IF NOT EXISTS rfp_periods (
  store INTEGER NOT NULL, wo INTEGER NOT NULL,
  start_at TEXT NOT NULL,              -- reached Ready for pickup (Portal's rfpWorkorderStatusDate when known)
  end_at TEXT,                         -- left it (picked up / moved back) · NULL = still there
  value REAL,                          -- cart value before tax, partner credits ignored (last seen while in RFP)
  PRIMARY KEY (store, wo, start_at)
);
CREATE INDEX IF NOT EXISTS rfp_open ON rfp_periods (store, end_at);
-- Portal's work order status names (from Portal's own code: ubif-util-store's status enum).
-- Status IDs alone appear in status histories (auditTrail) and change rows · join this table for names.
CREATE TABLE IF NOT EXISTS statuses (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
INSERT OR REPLACE INTO statuses (id, name) VALUES
  (1, 'Initial check-in'), (2, 'Need to order'), (3, 'Awaiting item'), (4, 'Awaiting device'), (5, 'Awaiting diagnostics'),
  (6, 'Awaiting partner approval'), (7, 'Awaiting callback'), (8, 'Ready for work'), (9, 'Diagnostics'), (10, 'Work in progress'),
  (11, 'Quality check'), (12, 'Repair summary'), (13, 'Ready for pickup'), (14, 'Sale complete'), (15, 'Closed'),
  (17, 'Device abandoned'), (22, 'Request buyout/replacement'), (23, 'Transferred to depot'), (24, 'Ready for Diag'),
  (25, 'Cancelled'), (26, 'Send to depot'), (27, 'Shipped by depot');

-- Oct 14, 2026: agents, programs that read the tracker on their own (the Mac's work order audit).
-- An agent has its own key pair · an admin's unlocked browser seals each granted store's key to it.
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,                 -- 32 hex, made by the agent
  name TEXT NOT NULL, public_jwk TEXT NOT NULL,
  token_hash TEXT NOT NULL,            -- sha256 hex of its token
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | active
  stores TEXT NOT NULL DEFAULT '[]',   -- JSON array of granted store ids
  created_at TEXT NOT NULL, approved_by TEXT, approved_at TEXT, last_seen_at TEXT, last_note TEXT,
  settings TEXT NOT NULL DEFAULT '{}',  -- audit settings set on the admin site (JSON · defaults filled when read)
  run_now INTEGER NOT NULL DEFAULT 0,   -- admin asked for a run now · the agent clears it with its report
  last_run TEXT                         -- JSON as last reported by the agent
);
CREATE TABLE IF NOT EXISTS agent_keys (
  agent_id TEXT NOT NULL, store INTEGER NOT NULL,
  wrapped TEXT NOT NULL,               -- the store's private key sealed to the agent's public key
  created_by TEXT, created_at TEXT,
  PRIMARY KEY (agent_id, store)
);

-- Nov 13, 2026: which agents are phones (Linkpearl, src/mobile-agent.js); migrations/2026-11-13-mobile-devices.sql
CREATE TABLE IF NOT EXISTS agent_kind (
  agent_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  created_at TEXT
);

-- Oct 17, 2026: Metrics page. When each WO sat in each (open) status · kept from each WO upload (src/metrics.js).
CREATE TABLE IF NOT EXISTS status_periods (
  store INTEGER NOT NULL, wo INTEGER NOT NULL,
  status_id INTEGER NOT NULL,
  start_at TEXT NOT NULL,              -- entered the status (UTC ISO)
  end_at TEXT,                         -- left it · NULL = still in it
  PRIMARY KEY (store, wo, start_at)
);
CREATE INDEX IF NOT EXISTS sp_end ON status_periods (store, end_at);
CREATE INDEX IF NOT EXISTS wo_created ON workorders (store, created_at);
CREATE INDEX IF NOT EXISTS rfp_start ON rfp_periods (store, start_at);
CREATE INDEX IF NOT EXISTS scans_at ON scans (store, at);
-- Oct 17, 2026: daily metrics, plain numbers uploaded by Aethernet (Tactician, Divination, Assize) for the admin Metrics page.
-- One row per store, day and metric (labor_hours, labor_hours_gm, headcount, am_orders, cleanings_linked, assize_fail, assize_flag, assize_note).
-- No customers, no staff names: `by_name` is only the uploader.
CREATE TABLE IF NOT EXISTS daily_metrics (store INTEGER NOT NULL, day TEXT NOT NULL, metric TEXT NOT NULL, value REAL NOT NULL, source TEXT, by_name TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (store, day, metric));
-- Oct 21, 2026: Assize rules as node graphs, edited and published on the admin site (page 'rules' · src/assize.js).
-- One row per rule and scope: 'all' (every store) or a store number as text ('914', that store's override).
CREATE TABLE IF NOT EXISTS assize_rules (
  rule TEXT NOT NULL,                  -- kebab-case rule id (Assize's code rules, or a graph-only rule made on the admin site)
  scope TEXT NOT NULL,                 -- 'all' or a store number as text
  draft TEXT,                          -- graph JSON being edited · NULL = none
  draft_errors TEXT,                   -- JSON list of the draft's errors (drafts may be invalid · publishing refuses them)
  draft_by TEXT, draft_at TEXT,
  published TEXT,                      -- graph JSON Assize runs · NULL = the code rule (or nothing, for a graph-only rule)
  published_version INTEGER NOT NULL DEFAULT 0,
  published_by TEXT, published_at TEXT,
  enabled INTEGER,                     -- 1 on, 0 off (raises nothing, code or graph), NULL = follow 'all' (for 'all': on)
  note TEXT,
  created_by TEXT, created_at TEXT,
  PRIMARY KEY (rule, scope)
);
-- Every publish (with its graph, so any version can come back) and every other change to a rule.
CREATE TABLE IF NOT EXISTS assize_rule_history (
  id INTEGER PRIMARY KEY,
  rule TEXT NOT NULL, scope TEXT NOT NULL,
  version INTEGER,                     -- publish: the new version · revert: the version copied into the draft
  graph TEXT,                          -- publish: the graph published · NULL for the other actions
  by_email TEXT, at TEXT NOT NULL, note TEXT,
  action TEXT NOT NULL                 -- publish | revert | delete | enable | disable | inherit | create
);
CREATE INDEX IF NOT EXISTS arh_rule ON assize_rule_history (rule, id);
-- Oct 23, 2026: Retrace, the inventory movement ledger (src/retrace.js, src/retrace-api.js).
-- Every label Retrace has seen per store: its last snapshot (the diff baseline) and its place in the serial-history queue.
CREATE TABLE IF NOT EXISTS inv_labels (
  store INTEGER NOT NULL,
  label TEXT NOT NULL,                 -- Portal's SerialNumber on the label (176255-0000514371; buyback B-<item>-<digits>)
  item TEXT, product TEXT,             -- item number, product name
  serial_status TEXT,                  -- SerialStatus (Available, Reserved, In Transit, Sold, ...)
  consignment TEXT,                    -- ConsignmentStatus as Portal sends it: 'Yes' (consigned) / 'No' (owned)
  wh_type TEXT,                        -- WarehouseLocationType: Main | Quarantine | Lost | Van
  wh_id TEXT,                          -- warehouse id when Portal gives one
  cost REAL, po TEXT, wo TEXT, sales_order TEXT, arrival TEXT, oem_serial TEXT, imei TEXT,
  serial_modified TEXT,                -- Portal's SerialModified (store-products): newer than the last history read = read it again
  first_seen TEXT NOT NULL, last_seen TEXT NOT NULL,
  last_change_at TEXT,                 -- last snapshot that differed from the one before
  last_history_at TEXT,                -- last serial-history read · NULL = never read
  history_hash TEXT,                   -- hash of the rows read then (same rows again = nothing to insert)
  need_history INTEGER NOT NULL DEFAULT 0,  -- 0 no · 1 backfill (never read) · 2 touched by a sweep / the watcher / a WO · 3 changed
  claimed_until TEXT,                  -- a browser is reading its history until then (others skip it)
  queued_at TEXT,                      -- last time a sweep / movement queued it (a read claimed before this doesn't clear need_history)
  vendor TEXT,                         -- Portal's Vendor on the label: "1" Distro, "6920" MobileSentrix (migrations/2026-11-24-retrace-source.sql)
  PRIMARY KEY (store, label)
);
CREATE INDEX IF NOT EXISTS inv_labels_need ON inv_labels (store, need_history, last_seen);
CREATE INDEX IF NOT EXISTS inv_labels_item ON inv_labels (store, item);
-- Labels dropped as not stock (history's current item BB0001): never queued, touched or stored again (migrations/2026-10-24-retrace-ignored-labels.sql).
CREATE TABLE IF NOT EXISTS inv_ignored_labels (
  store INTEGER NOT NULL,
  label TEXT NOT NULL,
  reason TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (store, label)
);
-- One row per movement of a label (or, label NULL, of an item: a WO parts event without a serial). Never trimmed.
-- kind / source / key: tracker-worker/src/retrace.js. key is the dedupe key: the same record read twice adds nothing.
CREATE TABLE IF NOT EXISTS inv_movements (
  id INTEGER PRIMARY KEY,
  store INTEGER NOT NULL,
  label TEXT, item TEXT,
  at TEXT NOT NULL,                    -- when it happened (UTC ISO)
  kind TEXT NOT NULL,                  -- received | reserved | unreserved | used | sold | ... | status_changed (unknown raw values)
  raw_status TEXT, raw_event TEXT,     -- Portal's own values, always kept
  ref_type TEXT, ref_id TEXT, ref_line TEXT,   -- the document: po | sales_order | journal | reason | wo | transfer | rma | ...
  from_wh TEXT, to_wh TEXT,
  user_name TEXT,                      -- who, when the source says (history User, WO event user, the signed-in tech for the watcher)
  source TEXT NOT NULL,                -- history | snapshot | wo | wo_event | transfer | count | rma | buyback | po | watch | sweep
  detail TEXT,                         -- short extra text (history Message, unmapped RefTable, product name, ...)
  key TEXT NOT NULL,
  recorded_at TEXT NOT NULL,           -- when the server got it
  UNIQUE (store, key)
);
CREATE INDEX IF NOT EXISTS inv_mv_item ON inv_movements (store, item, at);
CREATE INDEX IF NOT EXISTS inv_mv_label ON inv_movements (store, label, at);
CREATE INDEX IF NOT EXISTS inv_mv_ref ON inv_movements (store, ref_type, ref_id);
-- Per item: name, category and the last quantities per warehouse from inventory-lookup (the quantity diff's baseline).
CREATE TABLE IF NOT EXISTS inv_items (
  store INTEGER NOT NULL, item TEXT NOT NULL,
  name TEXT, category TEXT,
  qty TEXT,                            -- JSON { warehouseId: { onHand, available, reserved, inTransit, salesOnOrder, van } }
  qty_hash TEXT,
  first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, changed_at TEXT,
  PRIMARY KEY (store, item)
);
-- Small document headers for linking and display: transfers, RMA / buyback orders, counts, POs, vans, arrivals.
CREATE TABLE IF NOT EXISTS inv_docs (
  store INTEGER NOT NULL, type TEXT NOT NULL, id TEXT NOT NULL,
  status TEXT, at TEXT, counterpart TEXT,   -- counterpart: the other store, the vendor, the van
  data TEXT,                           -- JSON of the header's small fields (a PO: retrace.js poState, with its lines and labels' receive status)
  need_detail INTEGER NOT NULL DEFAULT 0,   -- a PO whose lines / receive details should be (re)read (new, or its tracked fields changed)
  first_seen TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (store, type, id)
);
CREATE INDEX IF NOT EXISTS inv_docs_need ON inv_docs (store, type, need_detail, at);
-- A document's status history (POs so far): one row per tracked field that changed (header status, approval, quantities,
-- tracking, auto-receive; 'line <n> received|shipped|cancelled|ordered'; 'label <label>' receive status). retrace.js poEvents.
CREATE TABLE IF NOT EXISTS inv_doc_events (
  store INTEGER NOT NULL, type TEXT NOT NULL, id TEXT NOT NULL,
  at TEXT NOT NULL,                    -- when the change was seen (the server's time: Portal gives none)
  field TEXT NOT NULL, old TEXT, new TEXT,
  by_source TEXT,                      -- list (a PO list row) | detail (header + receive details)
  UNIQUE (store, type, id, at, field)
);
CREATE INDEX IF NOT EXISTS inv_doc_events_doc ON inv_doc_events (store, type, id, at);
-- Per store and sweep: where the browser's last pass got to (JSON: window, last ids, ...). 'last_sweep' is the server's own row.
CREATE TABLE IF NOT EXISTS inv_cursors (
  store INTEGER NOT NULL, sweep TEXT NOT NULL,
  value TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (store, sweep)
);
-- Sales order → WO. Serial history names a WO's sales order (FSO…) but leaves the WO number blank; this ties them,
-- from the tracker's WO uploads (csuSalesOrderId, the cart's salesId) and label details (SalesOrderNumber + WorkOrderId).
CREATE TABLE IF NOT EXISTS inv_so_wo (
  store INTEGER NOT NULL, sales_order TEXT NOT NULL,
  wo TEXT NOT NULL,
  source TEXT,                         -- wo | label
  updated_at TEXT NOT NULL,
  PRIMARY KEY (store, sales_order)
);
CREATE INDEX IF NOT EXISTS inv_so_wo_wo ON inv_so_wo (store, wo);
-- Oct 24, 2026: Retrace's frozen baseline (migrations/2026-10-24-retrace-baseline.sql): the totals the gathering is measured against.
CREATE TABLE IF NOT EXISTS inv_item_counts (
  store INTEGER NOT NULL, item TEXT NOT NULL,
  labels INTEGER NOT NULL,             -- Portal's label count for the item at the store (sold included), read while counting
  counted_at TEXT NOT NULL,
  PRIMARY KEY (store, item)
);
CREATE TABLE IF NOT EXISTS inv_baseline (
  store INTEGER PRIMARY KEY,
  expected_items INTEGER, expected_labels INTEGER,   -- set together when the baseline freezes (counted_at); never changed after
  expected_pos INTEGER, pos_counted_at TEXT,         -- purchase orders (in transit + past), from Portal's list counts; may arrive before the freeze
  counted_at TEXT,                     -- the baseline froze · NULL = still counting
  backfill_done_at TEXT,               -- every step reached its total, once, for good (the manager popup's signal)
  created_at TEXT NOT NULL
);
-- Oct 24, 2026: Retrace's coverage check (migrations/2026-10-24-retrace-verify.sql): the last result per store and the spot check's ticks.
CREATE TABLE IF NOT EXISTS inv_verify (
  store INTEGER PRIMARY KEY,
  checked_at TEXT NOT NULL,            -- the last run (on demand, or when the baseline froze)
  result TEXT NOT NULL                 -- JSON: checks 1 to 4, the spot sample (labels), items still to hand the collector; capped at 60000 chars
);
-- Spot check: a person compared a sampled label's timeline with Portal's own and ticked it (matches 1; unticked = 0).
CREATE TABLE IF NOT EXISTS inv_verify_ticks (
  store INTEGER NOT NULL, label TEXT NOT NULL,
  checked_by TEXT NOT NULL, checked_at TEXT NOT NULL,
  matches INTEGER NOT NULL,
  PRIMARY KEY (store, label)
);
-- Oct 24, 2026: Cloudflare and Portal load (migrations/2026-10-24-usage-load.sql): daily counters for the admin Usage page (src/usage.js).
CREATE TABLE IF NOT EXISTS usage_load (
  day TEXT NOT NULL,                   -- UTC day (Cloudflare's)
  area TEXT NOT NULL,                  -- collector | retrace_admin | tracker | other (src/usage.js areaOf)
  requests INTEGER NOT NULL DEFAULT 0,
  rows_read INTEGER NOT NULL DEFAULT 0,      -- D1 rows read / written by those requests (meta.rows_read / rows_written of each result)
  rows_written INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, area)
);
CREATE TABLE IF NOT EXISTS usage_size (
  day TEXT PRIMARY KEY,
  bytes INTEGER NOT NULL               -- the tracker database's size, the newest meta.size_after seen that day
);
-- Retrace passes, per store and day: what the collector reports when a pass ends (POST /v1/:store/tracker/retrace/pass).
CREATE TABLE IF NOT EXISTS usage_pass (
  day TEXT NOT NULL, store INTEGER NOT NULL,
  passes INTEGER NOT NULL DEFAULT 0,
  portal_calls INTEGER NOT NULL DEFAULT 0, worker_calls INTEGER NOT NULL DEFAULT 0,
  seconds INTEGER NOT NULL DEFAULT 0,
  lookup_passes INTEGER NOT NULL DEFAULT 0, lookup_seconds INTEGER NOT NULL DEFAULT 0,   -- passes that ran the stock lookup, and its seconds
  PRIMARY KEY (day, store)
);
CREATE TABLE IF NOT EXISTS usage_browsers (
  day TEXT NOT NULL, store INTEGER NOT NULL,
  browser TEXT NOT NULL,               -- a random id each browser makes for itself (no name)
  PRIMARY KEY (day, store, browser)
);
-- Oct 25, 2026: sales-order link backfill (migrations/2026-10-25-retrace-so-need.sql).
CREATE TABLE IF NOT EXISTS inv_so_need (
  store INTEGER NOT NULL, sales_order TEXT NOT NULL,
  claimed_until TEXT,                  -- handed to a browser until then (a failed read comes back after it)
  none_at TEXT,                        -- label details were read for real and carried no WorkOrderId for this sales order
  PRIMARY KEY (store, sales_order)
);
-- Oct 26, 2026: latest full label listing per item (migrations/2026-10-26-retrace-listed.sql, src/retrace-listed.js).
CREATE TABLE IF NOT EXISTS inv_item_listed (
  store INTEGER NOT NULL, item TEXT NOT NULL,
  total INTEGER NOT NULL,              -- the listing's @odata.count (sold included)
  storable INTEGER NOT NULL,           -- labels in that listing Retrace can hold (not in inv_ignored_labels)
  listed_at TEXT NOT NULL,             -- when the listing was delivered (the sweep's time)
  PRIMARY KEY (store, item)
);
-- Oct 26, 2026: parts sold on each work order (migrations/2026-10-26-retrace-wo-parts.sql, src/retrace-wo-parts.js).
CREATE TABLE IF NOT EXISTS inv_wo_sold (
  store INTEGER NOT NULL, wo TEXT NOT NULL,
  cart_id TEXT,                        -- the WO's csuCartId (from the tracker's plain part)
  sales_order TEXT,                    -- the answer's salesId (FSO…)
  state TEXT NOT NULL,                 -- pending (handed out) | done | empty (no part lines) | failed (tried again) | gave_up (TRIES_MAX failures)
  lines INTEGER, labels INTEGER,       -- sales lines in the answer; part lines kept
  tries INTEGER NOT NULL DEFAULT 0,    -- failed reads in a row
  claimed_until TEXT, last_error TEXT,
  updated_at TEXT NOT NULL, done_at TEXT,
  PRIMARY KEY (store, wo)
);
CREATE TABLE IF NOT EXISTS inv_wo_parts (
  store INTEGER NOT NULL, wo TEXT NOT NULL,
  line TEXT NOT NULL,                  -- the sales line's lineId (else n<lineNumber>)
  label TEXT, item TEXT, sku TEXT, name TEXT,
  quantity REAL, price REAL, serial_status TEXT, line_type TEXT,
  sales_order TEXT, sold_at TEXT,      -- the answer's salesId and salesDate (else the WO's sold_at)
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (store, wo, line)
);
CREATE INDEX IF NOT EXISTS inv_wo_parts_label ON inv_wo_parts (store, label);

-- Per-store write budgets (src/budget.js; migrations/2026-11-11-write-budget.sql): counters per store, kind and UTC hour or day bucket.
CREATE TABLE IF NOT EXISTS write_budget (
  store INTEGER NOT NULL, kind TEXT NOT NULL, bucket TEXT NOT NULL,   -- bucket: 'YYYY-MM-DDTHH' (hour) or 'YYYY-MM-DD' (day), UTC
  n INTEGER NOT NULL DEFAULT 0, bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (store, kind, bucket)
);

-- Nov 13, 2026: Linkpearl alerts (src/mobile-alerts.js). Additive and idempotent: new tables and indexes only, no ALTER, nothing existing is touched.
-- Apply BEFORE deploying the tracker Worker build that has the alerts tick (the tick catches a missing table and does nothing, the routes answer 500 until it exists):
--   cd tracker-worker && npx wrangler d1 execute aethernet-tracker --remote --file=migrations/2026-11-13-mobile-alerts.sql
-- Needs 2026-11-13-mobile-devices.sql (agent_kind) applied first; the tick reads agents + agent_kind.

-- The alert feed, one row per condition per store. AUTOINCREMENT: ids are the poll cursor and are never reused after retention deletes.
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store INTEGER NOT NULL,
  type TEXT NOT NULL,                  -- stuck | pickup | followup | quiet | back (a quiet spell ended)
  subject TEXT NOT NULL,               -- the condition's key (de-duplication), see src/mobile-alerts.js
  level INTEGER NOT NULL DEFAULT 0,    -- the threshold this alert was raised for (days / hours / hour of day); a device sees its own level only
  wo INTEGER,                          -- work order number when there is one
  created_at TEXT NOT NULL,            -- ISO UTC
  data TEXT NOT NULL DEFAULT '{}',     -- JSON facts for the sentence (status, days, count, since, due): never a name, phone or e-mail
  backfill INTEGER NOT NULL DEFAULT 0, -- 1 = the condition was already old when first seen: feed only, never a notification
  cleared_at TEXT                      -- a quiet alert: scans resumed at this time
);
CREATE UNIQUE INDEX IF NOT EXISTS alerts_key ON alerts (store, type, subject, level);
CREATE INDEX IF NOT EXISTS alerts_feed ON alerts (store, id);
CREATE INDEX IF NOT EXISTS alerts_wo ON alerts (store, wo, type) WHERE wo IS NOT NULL;
CREATE INDEX IF NOT EXISTS alerts_at ON alerts (created_at);
CREATE INDEX IF NOT EXISTS alerts_open_quiet ON alerts (store) WHERE type = 'quiet' AND cleared_at IS NULL;

-- Per phone: its settings (JSON overrides of the defaults) and a read cursor: everything at or below read_upto is read.
CREATE TABLE IF NOT EXISTS alert_device (
  device_id TEXT PRIMARY KEY,          -- agents.id of the phone
  settings TEXT NOT NULL DEFAULT '{}',
  read_upto INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);

-- Individual reads above the cursor (a tap on one alert). "Mark all read" moves read_upto and clears these. Trimmed with the alerts they point at.
CREATE TABLE IF NOT EXISTS alert_reads (
  device_id TEXT NOT NULL,
  alert_id INTEGER NOT NULL,
  PRIMARY KEY (device_id, alert_id)
) WITHOUT ROWID;

-- Nov 13, 2026: the phone app's "recently closed" list filters closed work orders by close time.
CREATE INDEX IF NOT EXISTS wo_closed ON workorders (store, is_open, closed_at);

-- Linkshell (src/linkshell.js): pairings in progress and links between one Aethernet browser and one Linkpearl phone.
-- Additive only. Messages are not stored here: the link's Durable Object holds them, and only while the other end is offline.
CREATE TABLE IF NOT EXISTS linkshell_pairs (id TEXT PRIMARY KEY, store INTEGER NOT NULL, code_hash TEXT NOT NULL, pc_jwk TEXT NOT NULL, pc_name TEXT,
  agent_id TEXT, phone_jwk TEXT, link_id TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  pc_secret_hash TEXT); -- migration 2026-11-24-linkshell-pair-secret.sql: the PC's pairing secret (hash), never in the QR code
CREATE TABLE IF NOT EXISTS linkshell_links (id TEXT PRIMARY KEY, store INTEGER NOT NULL, agent_id TEXT NOT NULL, pc_token_hash TEXT NOT NULL, pc_name TEXT,
  pc_jwk TEXT NOT NULL, phone_jwk TEXT NOT NULL, created_at TEXT NOT NULL, used_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS linkshell_links_agent ON linkshell_links (agent_id);
CREATE INDEX IF NOT EXISTS linkshell_links_store ON linkshell_links (store);

-- Push (src/push.js, migration 2026-11-17-push.sql): one FCM token per phone, so Linkshell can wake it.
CREATE TABLE IF NOT EXISTS push_tokens (agent_id TEXT PRIMARY KEY, platform TEXT NOT NULL, token TEXT NOT NULL, updated_at TEXT NOT NULL);

-- Retrace item source (migration 2026-11-24-retrace-source.sql, src/retrace-source.js).
-- One row per item number, shared by every store (an item number only ever comes from one source).
-- manual: set by hand on the admin site, wins over the rules. auto: what the rules decided (NULL = they couldn't); conflict: the evidence disagrees.
CREATE TABLE IF NOT EXISTS inv_item_source (
  item TEXT PRIMARY KEY,
  manual TEXT, manual_by TEXT, manual_at TEXT,      -- distro | ms | other
  auto TEXT, auto_basis TEXT,                       -- distro | ms | other · vendor | po | name
  conflict INTEGER NOT NULL DEFAULT 0,
  evidence TEXT,                                    -- JSON { vendors: [{ vendor, n }], pos: [{ id, distro, vendor }], ms }
  auto_at TEXT
);
-- Per store: ordering is paused while any in-scope item has no source (or a conflict). pushed_at: the Linkpearl push for this pause went out.
CREATE TABLE IF NOT EXISTS inv_source_pause (
  store INTEGER PRIMARY KEY,
  unmarked INTEGER NOT NULL DEFAULT 0,
  paused_at TEXT, pushed_at TEXT, checked_at TEXT
);

-- Retrace tags and research notes on serials (migration 2026-12-02-retrace-tags.sql, src/retrace-tags.js).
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



-- Nov 30, 2026: the Aethernet connector (mcp-worker/, migrations/2026-11-30-mcp.sql), a read-only MCP server for AI clients.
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

-- Dec 5, 2026: draft purchase orders Aethernet makes in Portal (migrations/2026-12-05-po-drafts.sql, src/po-drafts.js).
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
  result TEXT, done_at TEXT,
  source TEXT, signature TEXT   -- 2026-12-06: ai | admin, and the AI agent's signature
);
CREATE INDEX IF NOT EXISTS po_requests_store ON po_requests (store, status, at);
-- Draft POs Aethernet made (the Top-up card or a request): the only POs a request may edit.
CREATE TABLE IF NOT EXISTS po_drafts (
  store INTEGER NOT NULL, po TEXT NOT NULL,
  source TEXT, request INTEGER, made_at TEXT NOT NULL,
  PRIMARY KEY (store, po)
);
