/*
  The connector's owner-only SQL tool: one read-only statement over the mcp_* views (tracker-worker/migrations/2026-11-30-mcp.sql).

  D1 has no read-only connection, so the statement is checked before it is sent:
    - comments and string literals are set aside first, so nothing below can be hidden in them;
    - one statement only (a trailing ';' is allowed), starting with SELECT or WITH;
    - no word that writes or changes the session (INSERT, UPDATE, DELETE, REPLACE INTO, CREATE, DROP, ALTER, ATTACH, PRAGMA, ...);
    - every name that is a real table, or a view that isn't an mcp_ view, is refused (read from sqlite_master), as are sqlite_*, _cf_* and
      pragma_* names, so the only things a query can read are the views below.
  It then runs as SELECT * FROM (<statement>) LIMIT 501 with a time limit, and the answer is cut to MAX_ROWS rows and MAX_BYTES of JSON.
*/
export const MAX_ROWS = 500, MAX_BYTES = 200000, MAX_SQL = 8000, TIME_LIMIT_MS = 10000;

// The views and their columns (the tool's description is built from this; test/mcp.test.mjs checks it against the database).
export const VIEWS = {
  mcp_workorders: 'store, wo, store_name, status_id, status_name, program_name, device, created_at, updated_at, is_open, closed_at, closed_reason, cart_total, cart_paid, cart_due, cart_value, last_cart_value, service_outcome, sold_at, issues, attention, bin, next_update, sla_end, rfp_at, notes_total, last_detail_at',
  mcp_status_periods: 'store, wo, status_id, start_at, end_at',
  mcp_wo_changes: 'store, wo, changed_at, field, old_value, new_value',
  mcp_statuses: 'id, name',
  mcp_sales: 'store, sale_id, wo, sale_day, sale_at, type, total, partner_credits, paid, completed_by, program, device, items, source',
  mcp_sales_days: 'store, day, source, synced_at, count, total',
  mcp_rfp_periods: 'store, wo, start_at, end_at, value',
  mcp_daily_metrics: 'store, day, metric, value, source, updated_at',
  mcp_scans: 'store, at, open_count, new_count, changed_count, need_count',
  mcp_inv_items: 'store, item, name, category, qty, first_seen, last_seen, changed_at',
  mcp_inv_labels: 'store, label, item, product, serial_status, consignment, wh_type, wh_id, cost, po, wo, sales_order, arrival, vendor, first_seen, last_seen, last_change_at',
  mcp_inv_movements: 'id, store, label, item, at, kind, raw_status, raw_event, ref_type, ref_id, ref_line, from_wh, to_wh, user_name, source, detail, recorded_at',
  mcp_inv_docs: 'store, type, id, status, at, counterpart, data, first_seen, updated_at',
  mcp_inv_doc_events: 'store, type, id, at, field, old_value, new_value, by_source',
  mcp_inv_so_wo: 'store, sales_order, wo, source, updated_at',
  mcp_inv_wo_parts: 'store, wo, line, label, item, sku, name, quantity, price, serial_status, line_type, sales_order, sold_at',
  mcp_inv_item_source: 'item, source, is_manual, conflict',
};

const WRITES = /\b(insert|update|delete|create|drop|alter|attach|detach|pragma|vacuum|reindex|analyze|begin|commit|rollback|savepoint|release|transaction|load_extension|upsert)\b/i;

const refuse = (message) => Object.assign(new Error(message), { status: 400 });

// Splits a statement into code (strings and comments blanked out) and the names it uses (bare words and quoted identifiers).
export function scan(sql) {
  let code = '';
  const names = [];
  for (let i = 0; i < sql.length;) {
    const c = sql[i], two = sql.slice(i, i + 2);
    if (two === '--') { const e = sql.indexOf('\n', i); i = e < 0 ? sql.length : e; code += ' '; continue; }
    if (two === '/*') { const e = sql.indexOf('*/', i + 2); if (e < 0) throw refuse('unclosed comment'); i = e + 2; code += ' '; continue; }
    if (c === "'") { // string literal ('' escapes a quote)
      let j = i + 1;
      for (;;) { const k = sql.indexOf("'", j); if (k < 0) throw refuse('unclosed string'); if (sql[k + 1] === "'") { j = k + 2; continue; } j = k + 1; break; }
      code += " '' "; i = j; continue;
    }
    if (c === '"' || c === '`' || c === '[') { // quoted identifier
      const close = c === '[' ? ']' : c;
      let j = i + 1, name = '';
      for (;;) { const k = sql.indexOf(close, j); if (k < 0) throw refuse('unclosed quoted name'); if (close !== ']' && sql[k + 1] === close) { name += sql.slice(j, k + 1); j = k + 2; continue; } name += sql.slice(j, k); j = k + 1; break; }
      names.push(name.toLowerCase()); code += ' q '; i = j; continue;
    }
    code += c; i++;
  }
  for (const w of code.match(/[A-Za-z_][A-Za-z0-9_$]*/g) || []) names.push(w.toLowerCase());
  return { code, names };
}

// Throws a 400 with the reason, or returns the statement ready to wrap (trailing ';' removed).
export function checkSql(sql, denied) {
  if (typeof sql !== 'string' || !sql.trim()) throw refuse('sql required');
  if (sql.length > MAX_SQL) throw refuse('sql too long (' + MAX_SQL + ' characters at most)');
  const { code, names } = scan(sql);
  const body = code.replace(/;\s*$/, '');
  if (body.includes(';')) throw refuse('one statement only');
  if (!/^\s*(select|with)\b/i.test(body)) throw refuse('only SELECT (or WITH ... SELECT) is allowed');
  const w = body.match(WRITES);
  if (w) throw refuse('not allowed: ' + w[1].toUpperCase());
  if (/\breplace\s+into\b/i.test(body) || /\bon\s+conflict\b/i.test(body)) throw refuse('not allowed: REPLACE');
  for (const n of names) {
    if (/^(sqlite_|_cf_|pragma_|d1_)/.test(n) || denied.has(n)) throw refuse('"' + n + '" is not readable here; use the mcp_ views (' + Object.keys(VIEWS).join(', ') + ')');
  }
  return sql.trim().replace(/;\s*$/, '');
}

// Names a query may not use: every table, and every view that isn't one of ours. Read once per isolate.
let deniedCache = null;
export async function deniedNames(T) {
  if (deniedCache) return deniedCache;
  const r = await T.prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view')").all();
  const set = new Set();
  for (const x of r.results) { const n = String(x.name).toLowerCase(); if (x.type === 'table' || !Object.prototype.hasOwnProperty.call(VIEWS, n)) set.add(n); }
  deniedCache = set;
  return set;
}
export const resetDeniedCache = () => { deniedCache = null; };

export async function runQuery(env, sql) {
  const stmt = checkSql(sql, await deniedNames(env.TR));
  const run = env.TR.prepare('SELECT * FROM (' + stmt + '\n) LIMIT ' + (MAX_ROWS + 1)).all();
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(refuse('query took longer than ' + TIME_LIMIT_MS / 1000 + ' seconds')), TIME_LIMIT_MS); });
  let r;
  try { r = await Promise.race([run, late]); } catch (e) {
    if (e && e.status) throw e;
    throw refuse('query failed: ' + String((e && e.message) || e).replace(/^D1_ERROR:\s*/, '').slice(0, 300));
  } finally { clearTimeout(timer); }
  let rows = r.results || [], truncated = rows.length > MAX_ROWS;
  if (truncated) rows = rows.slice(0, MAX_ROWS);
  while (rows.length && JSON.stringify(rows).length > MAX_BYTES) { rows = rows.slice(0, Math.floor(rows.length / 2)); truncated = true; }
  return { rows, count: rows.length, truncated };
}

export const queryDescription = () => 'Run one read-only SQL statement (SQLite, SELECT or WITH) over these views. Times are ISO UTC text; store is the store number; '
  + 'status_id names are in mcp_statuses; issues, items, qty and data are JSON text (use json_extract / json_each). At most ' + MAX_ROWS + ' rows.\n'
  + Object.entries(VIEWS).map(([v, cols]) => v + '(' + cols + ')').join('\n')
  + '\n' + RETRACE_NOTES;

// What earlier sessions learned the hard way about the Retrace views (stock, usage and orders).
const RETRACE_NOTES = 'Retrace caveats:\n'
  + '- Stock now: Portal\'s own numbers are mcp_inv_items.qty, JSON per warehouse {onHand, available, reserved, inTransit}; warehouse ids ending in Q are quarantine. '
  + 'mcp_inv_labels.serial_status lags (InTransit and Reserved labels often stay so after receipt or after the work order closes), so don\'t count stock from labels.\n'
  + '- Reserved includes Arrivals: an arrival (appointment, not yet checked in) can reserve parts on its own sales order (FSO...). '
  + 'Such a label has arrival and sales_order set and wo empty, and mcp_inv_so_wo has no row for that sales order until check-in; '
  + 'the work order then takes the same sales order (wo set, arrival kept). Movements show these as kind reserved, ref_type sales_order (never ref_type arrival). '
  + 'qty.reserved and qty.salesOnOrder count them and qty.available leaves them out, so parts committed to work orders and arrivals = qty.reserved, '
  + 'not a count of work order parts.\n'
  + '- Usage: count DISTINCT label over mcp_inv_movements kind IN (\'used\',\'sold\') and leave out source = \'snapshot\': '
  + 'snapshot rows are when Retrace first saw a label already sold, not when it sold (a backfill on 2026-10-24..28 put months of old sales on those days). '
  + 'Prefer 28 and 56 day windows.\n'
  + '- POs: mcp_inv_docs type \'po\', data JSON has info.pool (Default, JIT = for a work order, AUTO-ORDER = Portal\'s automatic safety-stock orders), lines[] and mergedInto. '
  + 'AUTO-ORDER POs show Canceled because Portal merges them: their lines are split across the POs (Default and JIT) dated the same day as the mergedInto PO, which names only one of them, so match lines by item across all of those. Line outstanding = ordered - received - cancelled '
  + '(the line remaining field is unreliable). Old POs still in Backorder are mostly stale.\n'
  + '- Item source (Distro / MS / Other) is mcp_inv_item_source; price is the last PO line price; consignment Yes means paid when used.';
