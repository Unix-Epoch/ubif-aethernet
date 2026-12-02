// The Aethernet connector (mcp-worker/): OAuth (registration, consent, PKCE, single-use codes, refresh rotation), who may sign in, MCP
// (initialize, tools/list per person, tools/call), store scoping, the owner-only SQL tool's guard, the mcp_ views, and the audit log.
// Local D1 seeded by mobile-helpers; everything invented.
import assert from 'node:assert/strict';
import { setup, OWNER } from './mobile-helpers.mjs';
import connector from '../../mcp-worker/src/index.js';
import { VIEWS, checkSql, scan } from '../../mcp-worker/src/sql.js';

const T = await setup('.wrangler-test-mcp');
const { env } = T;
const E = Object.assign({}, T.E, { LOCAL_TEST: '1', HOME_STORE: '914' });
const O = 'http://localhost';
const VIEWER = 'viewer@x.com', STRANGER = 'nobody@x.com';
await env.TR.prepare("INSERT INTO people (email, name, scope, stores, pages, details, added_at) VALUES (?, 'Viewer', 'stores', '[326]', '[\"wos\"]', 0, ?)").bind(VIEWER, new Date().toISOString()).run();

const call = async (method, path, { body, headers = {}, form } = {}) => {
  const init = { method, headers: { ...headers }, redirect: 'manual' };
  if (form) { init.body = new URLSearchParams(form).toString(); init.headers['content-type'] = 'application/x-www-form-urlencoded'; }
  else if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  const r = await connector.fetch(new Request(O + path, init), E);
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch (_) {}
  return { status: r.status, j, text, h: r.headers };
};
const b64u = (b) => Buffer.from(b).toString('base64url');
const pkce = async () => { const v = b64u(crypto.getRandomValues(new Uint8Array(32))); return { v, c: b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)))) }; };

// ---- metadata
let r = await call('GET', '/.well-known/oauth-protected-resource');
assert.equal(r.j.resource, O + '/mcp');
assert.deepEqual(r.j.authorization_servers, [O]);
r = await call('GET', '/.well-known/oauth-authorization-server');
assert.equal(r.j.token_endpoint, O + '/token');
assert.deepEqual(r.j.code_challenge_methods_supported, ['S256']);

// ---- registration
r = await call('POST', '/register', { body: { client_name: 'Bad', redirect_uris: ['javascript:alert(1)'] } });
assert.equal(r.status, 400);
r = await call('POST', '/register', { body: { client_name: 'Bad', redirect_uris: ['http://evil.example/cb'] } });
assert.equal(r.status, 400, 'plain http only to loopback');
r = await call('POST', '/register', { body: { client_name: 'Secret asker', redirect_uris: ['https://ai.example/cb'], token_endpoint_auth_method: 'client_secret_post' } });
assert.equal(r.status, 201, 'a client asking for a secret is registered as public');
assert.equal(r.j.token_endpoint_auth_method, 'none');
r = await call('POST', '/register', { body: { client_name: 'Test AI', redirect_uris: ['https://ai.example/cb', 'http://127.0.0.1:3334/cb'] } });
assert.equal(r.status, 201);
const CID = r.j.client_id, CB = 'https://ai.example/cb';
assert.match(CID, /^aec_/);

// ---- authorize
const authQ = (o) => '/authorize?' + new URLSearchParams(Object.assign({ response_type: 'code', client_id: CID, redirect_uri: CB, code_challenge_method: 'S256', state: 'st8' }, o)).toString();
r = await call('GET', authQ({ code_challenge: 'x'.repeat(43), redirect_uri: 'https://other.example/cb', as: OWNER }));
assert.equal(r.status, 400, 'unregistered redirect: an error page, no redirect');
assert.equal(r.h.get('location'), null);
r = await call('GET', authQ({ as: OWNER }));
assert.equal(r.status, 302);
assert.match(r.h.get('location'), /^https:\/\/ai\.example\/cb\?error=invalid_request/);
const p1 = await pkce();
r = await call('GET', authQ({ code_challenge: p1.c, as: STRANGER }));
assert.equal(r.status, 403);
assert.match(r.text, /No access\./);
r = await call('GET', authQ({ code_challenge: p1.c, scope: 'notes:read', as: OWNER }));
assert.match(r.h.get('location'), /error=invalid_scope/, 'phase 1 has data:read only');
r = await call('GET', authQ({ code_challenge: p1.c, as: OWNER }));
assert.equal(r.status, 200);
assert.match(r.text, /Allow Test AI to read Aethernet data\?/);
assert.match(r.text, /owner@x\.com · ai\.example/);
assert.equal(r.h.get('x-frame-options'), 'DENY');

const consent = (code_challenge, as, decision = 'allow', headers = { 'sec-fetch-site': 'same-origin' }) => call('POST', '/authorize?as=' + encodeURIComponent(as), {
  headers, form: { response_type: 'code', client_id: CID, redirect_uri: CB, code_challenge_method: 'S256', code_challenge, state: 'st8', scope: '', resource: '', decision } });
r = await consent(p1.c, OWNER, 'allow', { 'sec-fetch-site': 'cross-site' });
assert.equal(r.status, 403, 'consent from another site refused');
r = await consent(p1.c, OWNER, 'deny');
assert.match(r.h.get('location'), /error=access_denied/);
r = await consent(p1.c, OWNER);
assert.equal(r.status, 302);
let loc = new URL(r.h.get('location'));
assert.equal(loc.origin + loc.pathname, CB);
assert.equal(loc.searchParams.get('state'), 'st8');
assert.equal(loc.searchParams.get('iss'), O);
const code1 = loc.searchParams.get('code');

// ---- token
const exchange = (code, verifier, extra = {}) => call('POST', '/token', { form: Object.assign({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: CID, redirect_uri: CB }, extra) });
r = await exchange(code1, (await pkce()).v);
assert.equal(r.j.error, 'invalid_grant', 'wrong verifier');
r = await exchange(code1, p1.v);
assert.equal(r.j.error, 'invalid_grant', 'a code is spent by its first exchange, even a failed one');
const p2 = await pkce();
loc = new URL((await consent(p2.c, OWNER)).h.get('location'));
r = await exchange(loc.searchParams.get('code'), p2.v, { redirect_uri: 'http://127.0.0.1:3334/cb' });
assert.equal(r.j.error, 'invalid_grant', 'redirect_uri must match the one the code was issued for');
const p3 = await pkce();
loc = new URL((await consent(p3.c, OWNER)).h.get('location'));
const code3 = loc.searchParams.get('code');
r = await exchange(code3, p3.v);
assert.equal(r.status, 200);
assert.equal(r.j.token_type, 'Bearer');
assert.equal(r.j.scope, 'data:read');
let ownerTok = r.j.access_token, ownerRefresh = r.j.refresh_token;
r = await exchange(code3, p3.v);
assert.equal(r.j.error, 'invalid_grant', 'codes are single use');
const stored = await env.TR.prepare('SELECT COUNT(*) AS n FROM mcp_tokens WHERE hash = ? OR hash = ?').bind(ownerTok, ownerRefresh).first();
assert.equal(stored.n, 0, 'tokens are stored only as hashes');

// refresh: rotation, old refresh token spent
r = await call('POST', '/token', { headers: { authorization: 'Basic ' + btoa(CID + ':') }, form: { grant_type: 'refresh_token', refresh_token: ownerRefresh } });
assert.equal(r.status, 200, 'client id sent as HTTP Basic');
const newRefresh = r.j.refresh_token; ownerTok = r.j.access_token;
r = await call('POST', '/token', { form: { grant_type: 'refresh_token', refresh_token: ownerRefresh, client_id: CID } });
assert.equal(r.j.error, 'invalid_grant');
r = await call('POST', '/token', { form: { grant_type: 'refresh_token', refresh_token: newRefresh, client_id: 'aec_other' } });
assert.equal(r.j.error, 'invalid_grant', 'refresh token bound to its client');

// a viewer (people list: store 326, Work orders page only)
const pv = await pkce();
loc = new URL((await consent(pv.c, VIEWER)).h.get('location'));
const viewerTok = (await exchange(loc.searchParams.get('code'), pv.v)).j.access_token;
assert.match(viewerTok, /^aea_/);

// ---- MCP
let rid = 0;
const rpc = (tok, method, params) => call('POST', '/mcp', { headers: tok ? { authorization: 'Bearer ' + tok, accept: 'application/json, text/event-stream' } : {}, body: { jsonrpc: '2.0', id: ++rid, method, params } });
const tool = async (tok, name, args) => { const x = await rpc(tok, 'tools/call', { name, arguments: args }); assert.equal(x.status, 200, JSON.stringify(x.j)); return x.j.result; };
const data = (res) => { assert.equal(res.isError, false, res.content && res.content[0].text); return JSON.parse(res.content[0].text); };
const outputs = [];

r = await rpc(null, 'initialize', {});
assert.equal(r.status, 401);
assert.match(r.h.get('www-authenticate'), /resource_metadata="http:\/\/localhost\/\.well-known\/oauth-protected-resource"/);
r = await rpc('aea_' + 'x'.repeat(43), 'initialize', {});
assert.equal(r.status, 401);
assert.match(r.h.get('www-authenticate'), /error="invalid_token"/);
r = await rpc(ownerTok, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
assert.equal(r.j.result.protocolVersion, '2025-06-18');
assert.ok(r.j.result.capabilities.tools);
r = await call('POST', '/mcp', { headers: { authorization: 'Bearer ' + ownerTok }, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
assert.equal(r.status, 202);
r = await call('GET', '/mcp');
assert.equal(r.status, 401, 'a GET without a token starts sign-in too');
assert.match(r.h.get('www-authenticate'), /resource_metadata=/);
r = await call('GET', '/mcp', { headers: { authorization: 'Bearer ' + ownerTok } });
assert.equal(r.status, 405);

r = await rpc(ownerTok, 'tools/list', {});
const ownerTools = r.j.result.tools.map((t) => t.name);
assert.ok(ownerTools.includes('query') && ownerTools.includes('inventory_search') && ownerTools.includes('work_orders'));
assert.ok(r.j.result.tools.every((t) => t.annotations.readOnlyHint === true));
r = await rpc(viewerTok, 'tools/list', {});
const viewerTools = r.j.result.tools.map((t) => t.name);
assert.ok(viewerTools.includes('work_orders') && !viewerTools.includes('query') && !viewerTools.includes('inventory_search') && !viewerTools.includes('trends'));
r = await rpc(viewerTok, 'tools/call', { name: 'query', arguments: { sql: 'SELECT 1' } });
assert.equal(r.j.error.code, -32602, 'the SQL tool does not exist for anyone but the owner');

// work orders: home store 914 by default (3 open there in the seed), every row plain
let res = data(await tool(ownerTok, 'work_orders', {}));
outputs.push(res);
assert.deepEqual(res.stores, [914]);
assert.equal(res.rows.length, 3);
assert.ok(res.rows.every((x) => 'nextUpdate' in x && 'slaEnd' in x && 'bin' in x && 'lane' in x));
res = data(await tool(ownerTok, 'work_orders', { store: 'all', lanes: ['rfp'] }));
outputs.push(res);
assert.deepEqual(res.rows.map((x) => x.wo).sort(), [3, 4]);
res = data(await tool(ownerTok, 'work_order', { wo: 1 }));
outputs.push(res);
assert.equal(res.wo.wo, 1);
res = data(await tool(ownerTok, 'find_work_order', { number: '100' }));
outputs.push(res);
res = data(await tool(ownerTok, 'store_summary', { store: 914 }));
outputs.push(res);
assert.equal(res.lanes.total, 3);
outputs.push(data(await tool(ownerTok, 'trends', { period: 'week' })));
outputs.push(data(await tool(ownerTok, 'inventory_search', {})));
outputs.push(data(await tool(ownerTok, 'purchase_orders', {})));
outputs.push(data(await tool(ownerTok, 'prices', {})));
let bad = await tool(ownerTok, 'work_orders', { store: 999 });
assert.equal(bad.isError, true);
bad = await tool(ownerTok, 'work_orders', { nope: 1 });
assert.equal(bad.isError, true);
assert.match(bad.content[0].text, /unknown argument/);

// the viewer: store 326 only (their home store, since 914 isn't theirs)
res = data(await tool(viewerTok, 'work_orders', {}));
assert.deepEqual(res.stores, [326]);
bad = await tool(viewerTok, 'work_orders', { store: 914 });
assert.equal(bad.isError, true);
assert.match(bad.content[0].text, /store must be one of 326/);
bad = await tool(viewerTok, 'work_order', { wo: 1, store: 914 });
assert.equal(bad.isError, true);

// nothing sealed in any answer
for (const o of outputs) { const s = JSON.stringify(o); assert.ok(!/"(card|sealed|cards|customerName)"/.test(s), s.slice(0, 200)); }

// ---- the SQL tool
const q = async (sql) => tool(ownerTok, 'query', { sql });
res = data(await q('SELECT store, COUNT(*) AS n FROM mcp_workorders GROUP BY store ORDER BY store'));
assert.deepEqual(res.rows, [{ store: 326, n: 1 }, { store: 536, n: 2 }, { store: 914, n: 3 }]);
res = data(await q("WITH o AS (SELECT store FROM mcp_workorders WHERE is_open = 1) SELECT COUNT(*) AS n FROM o;"));
assert.equal(res.rows[0].n, 6, 'WITH works inside the row-limit wrapper');
res = data(await q("SELECT 'drop table people; delete' AS words -- a comment with DELETE"));
assert.equal(res.rows[0].words, 'drop table people; delete', 'words inside strings and comments are fine');
res = data(await q('SELECT s.name, COUNT(*) AS n FROM mcp_workorders w JOIN mcp_statuses s ON s.id = w.status_id GROUP BY s.name ORDER BY s.name'));
assert.ok(res.rows.length >= 3);
for (const [sql, why] of [
  ['SELECT * FROM workorders', /"workorders" is not readable/],
  ['SELECT card FROM "workorders"', /"workorders" is not readable/],
  ['SELECT * FROM [people]', /"people" is not readable/],
  ['SELECT * FROM mcp_tokens', /"mcp_tokens" is not readable/],
  ['SELECT * FROM sqlite_master', /not readable/],
  ["SELECT * FROM pragma_table_info('people')", /not readable/],
  ['DELETE FROM mcp_workorders', /only SELECT/],
  ['WITH x AS (SELECT 1) DELETE FROM mcp_workorders', /not allowed: DELETE/],
  ['SELECT 1; SELECT 2', /one statement only/],
  ['SELECT 1 /* x', /unclosed comment/],
  ["SELECT 'x", /unclosed string/],
  ['PRAGMA table_list', /only SELECT/],
  ['SELECT * FROM mcp_sales_days, sales', /"sales" is not readable/],
]) {
  bad = await q(sql);
  assert.equal(bad.isError, true, sql);
  assert.match(bad.content[0].text, why, sql);
}
assert.throws(() => checkSql('select 1 from x; ', new Set()) && checkSql('insert into x values (1)', new Set()), /only SELECT/);
assert.deepEqual(scan('SELECT "a""b", [c d] FROM t').names.slice(0, 2), ['a"b', 'c d']);

// the views match VIEWS, and none carries a sealed or identifying column
const dbViews = (await env.TR.prepare("SELECT name FROM sqlite_master WHERE type = 'view' AND name LIKE 'mcp\\_%' ESCAPE '\\'").all()).results.map((x) => x.name).sort();
assert.deepEqual(dbViews, Object.keys(VIEWS).sort());
for (const [v, cols] of Object.entries(VIEWS)) {
  const got = (await env.TR.prepare('SELECT name FROM pragma_table_info(?)').bind(v).all()).results.map((x) => x.name);
  assert.deepEqual(got, cols.split(', '), v);
  assert.ok(!got.some((c) => /^(card|sealed|plain|imei|oem_serial|token|hash|wrapped|code_hash|public_jwk)$/.test(c)), v);
}

// ---- audit: every call logged with the person, the tool and the client
const logs = (await env.TR.prepare("SELECT email, action, store, wo, detail FROM access_log WHERE action LIKE 'mcp:%' ORDER BY id").all()).results;
assert.ok(logs.some((l) => l.email === OWNER && l.action === 'mcp:work_order' && l.wo === 1));
assert.ok(logs.some((l) => l.action === 'mcp:query' && l.detail.startsWith('Test AI · SELECT store, COUNT(*)') && /3 rows$/.test(l.detail)));
assert.ok(logs.some((l) => l.action === 'mcp:query' && /refused: "workorders" is not readable/.test(l.detail)));
assert.ok(logs.some((l) => l.email === VIEWER && l.action === 'mcp:work_orders' && /refused/.test(l.detail)));

// ---- cut-offs: removed from the people list → refused at once; an expired token → 401
await env.TR.prepare('DELETE FROM people WHERE email = ?').bind(VIEWER).run();
r = await rpc(viewerTok, 'tools/list', {});
assert.equal(r.status, 403);
await env.TR.prepare("UPDATE mcp_tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE kind = 'access'").run();
r = await rpc(ownerTok, 'tools/list', {});
assert.equal(r.status, 401);

await T.dispose();
console.log('mcp: all passed');
