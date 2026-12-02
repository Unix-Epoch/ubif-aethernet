/*
  OAuth 2.1 for the connector, as the MCP authorization spec expects of a remote server: the Worker is both the authorization server and the
  protected resource. Public clients only (no client secrets), PKCE S256 required, redirect URIs matched exactly.

    GET  /.well-known/oauth-protected-resource[/mcp]   RFC 9728: the resource (/mcp) and its authorization server (this origin)
    GET  /.well-known/oauth-authorization-server        RFC 8414 metadata
    POST /register                                      RFC 7591 dynamic client registration (name + redirect URIs → client_id)
    GET  /authorize                                     behind Cloudflare Access: who is signing in, then a consent page (Allow / Cancel)
    POST /authorize                                     the consent page's answer (same-origin only); Allow → redirect with a one-time code
    POST /token                                         authorization_code (with code_verifier) or refresh_token → access + refresh token

  Who may finish sign-in: anyone the admin site's access list lets see data (tracker-worker/src/access.js accessOf: a developer in
  TRACKER_OWNERS, or a person with one of DATA_PAGES). The list is read again at every token exchange and on every MCP call, so removing a
  person there cuts them off within one call. Codes live CODE_TTL, access tokens ACCESS_TTL, refresh tokens REFRESH_TTL; a refresh token
  is used once (a new pair replaces it). Only sha256 hashes of codes and tokens are stored (tracker D1: mcp_clients, mcp_codes, mcp_tokens).
*/
import { accessOf } from '../../tracker-worker/src/access.js';
import { accessEmail, AUTH_MESSAGES } from './access-jwt.js';

export const SCOPES = ['data:read'];
export const DATA_PAGES = ['wos', 'sales', 'metrics', 'retrace'];
export const CODE_TTL = 5 * 60, ACCESS_TTL = 60 * 60, REFRESH_TTL = 30 * 86400;
export const MAX_CLIENTS = 200, UNUSED_CLIENT_DAYS = 7;

const te = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const randomToken = (prefix) => prefix + b64u(crypto.getRandomValues(new Uint8Array(32)));
export const sha256hex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(s)))].map((x) => x.toString(16).padStart(2, '0')).join('');
const s256 = async (verifier) => b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(verifier))));
const nowIso = () => new Date().toISOString();
const later = (s) => new Date(Date.now() + s * 1000).toISOString();
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-expose-headers': 'www-authenticate, mcp-session-id' };
export const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS, ...extra } });
const oauthError = (error, description, status = 400) => json({ error, error_description: description }, status);

// Who may use the connector at all (sign-in, token exchange, every MCP call).
export async function connectorUser(env, email) {
  const who = await accessOf(env, email);
  if (!who) return null;
  return who.owner || who.pages.some((p) => DATA_PAGES.includes(p)) ? who : null;
}

// ---------------------------------------------------------------- metadata
export const resourceMetadata = (origin) => ({ resource: origin + '/mcp', authorization_servers: [origin], scopes_supported: SCOPES, bearer_methods_supported: ['header'], resource_name: 'Aethernet' });
export const serverMetadata = (origin) => ({
  issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token', registration_endpoint: origin + '/register',
  response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'], scopes_supported: SCOPES,
});

// ---------------------------------------------------------------- registration
// https anywhere; http only to this machine (loopback, RFC 8252); a private app scheme (cursor://…). Never script-like schemes or fragments.
export function redirectOk(u) {
  if (typeof u !== 'string' || u.length > 500) return false;
  let x; try { x = new URL(u); } catch (_) { return false; }
  if (x.hash) return false;
  if (x.protocol === 'https:') return true;
  if (x.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
  return /^[a-z][a-z0-9+.-]*:$/.test(x.protocol) && !['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:', 'ws:', 'wss:', 'ftp:'].includes(x.protocol);
}

export async function register(req, env) {
  let b; try { b = await req.json(); } catch (_) { return oauthError('invalid_client_metadata', 'JSON body required'); }
  const uris = Array.isArray(b && b.redirect_uris) ? b.redirect_uris : [];
  if (!uris.length || uris.length > 5 || !uris.every(redirectOk)) return oauthError('invalid_redirect_uri', 'redirect_uris: 1 to 5 https, loopback http or app URIs');
  // Every client is registered as public (no secret, PKCE instead), whatever method it asks for: RFC 7591 lets the server
  // replace requested metadata, and the answer's token_endpoint_auth_method 'none' tells the client. Refusing instead breaks
  // clients that ask for client_secret_post or client_secret_basic by default.
  const name = clean(b.client_name, 60) || 'AI client';
  const T = env.TR;
  const cutoff = new Date(Date.now() - UNUSED_CLIENT_DAYS * 86400000).toISOString();
  await T.prepare('DELETE FROM mcp_clients WHERE last_used_at IS NULL AND created_at < ?').bind(cutoff).run();
  if ((await T.prepare('SELECT COUNT(*) AS n FROM mcp_clients').first()).n >= MAX_CLIENTS) return oauthError('temporarily_unavailable', 'too many clients', 429);
  const id = 'aec_' + b64u(crypto.getRandomValues(new Uint8Array(16)));
  const at = nowIso();
  await T.prepare('INSERT INTO mcp_clients (id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)').bind(id, name, JSON.stringify(uris), at).run();
  return json({ client_id: id, client_name: name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    token_endpoint_auth_method: 'none', client_id_issued_at: Math.floor(Date.parse(at) / 1000) }, 201);
}

// ---------------------------------------------------------------- authorize
const page = (body, status = 200) => new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aethernet</title><style>'
  + ':root{color-scheme:light dark;--bg:#f6f5f8;--card:#fff;--ink:#1d1b22;--quiet:#6b6775;--line:#dcd8e3;--accent:#6b4fd8}'
  + '@media (prefers-color-scheme:dark){:root{--bg:#141218;--card:#1e1b24;--ink:#ece9f2;--quiet:#a7a1b3;--line:#35303f;--accent:#9d86ff}}'
  + 'body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}'
  + 'main{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:28px;width:min(360px,calc(100vw - 32px));box-sizing:border-box}'
  + 'h1{font-size:18px;margin:0 0 8px}p{margin:0 0 20px;color:var(--quiet)}form{display:flex;gap:8px;justify-content:flex-end}'
  + 'button{font:inherit;border-radius:8px;padding:8px 16px;border:1px solid var(--line);background:transparent;color:var(--ink);cursor:pointer}'
  + 'button[value=allow]{background:var(--accent);border-color:var(--accent);color:#fff}</style></head><body><main>' + body + '</main></body></html>',
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } });
const errorPage = (msg, status = 400) => page('<h1>' + esc(msg) + '</h1>', status);

const PARAMS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'];

function back(redirectUri, params) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { location: u.toString(), 'cache-control': 'no-store' } });
}

// Same check as the admin site's sameSiteCheck: the consent answer must come from this site's own page.
function sameOrigin(req) {
  const sfs = req.headers.get('sec-fetch-site'), origin = req.headers.get('origin');
  return sfs != null ? sfs === 'same-origin' : origin != null && origin === new URL(req.url).origin;
}

export async function authorize(req, env) {
  const origin = new URL(req.url).origin;
  let p;
  if (req.method === 'POST') {
    if (!sameOrigin(req)) return errorPage('Cross-site request refused.', 403);
    const f = await req.formData().catch(() => null);
    if (!f) return errorPage('Bad request.');
    p = Object.fromEntries([...PARAMS, 'decision'].map((k) => [k, typeof f.get(k) === 'string' ? f.get(k) : '']));
  } else {
    const q = new URL(req.url).searchParams;
    p = Object.fromEntries(PARAMS.map((k) => [k, q.get(k) || '']));
  }
  // Client and redirect URI first: until both check out, nothing is sent anywhere.
  const client = p.client_id ? await env.TR.prepare('SELECT * FROM mcp_clients WHERE id = ?').bind(p.client_id).first() : null;
  if (!client) return errorPage('Unknown app.');
  if (!JSON.parse(client.redirect_uris).includes(p.redirect_uri)) return errorPage('Redirect address not registered.');
  const fail = (error, description) => back(p.redirect_uri, { error, error_description: description, state: p.state, iss: origin });
  if (p.response_type !== 'code') return fail('unsupported_response_type', 'response_type must be code');
  if (p.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge)) return fail('invalid_request', 'PKCE with code_challenge_method S256 required');
  const scope = scopeOf(p.scope);
  if (!scope) return fail('invalid_scope', 'supported scopes: ' + SCOPES.join(' '));
  if (p.resource && !resourceOk(p.resource, origin)) return fail('invalid_target', 'resource must be ' + origin + '/mcp');

  let email;
  try { email = await accessEmail(req, env); } catch (e) { return errorPage(AUTH_MESSAGES.has(e && e.message) ? e.message : 'Not signed in.', 403); }
  const who = await connectorUser(env, email);
  if (!who) return errorPage('No access.', 403);

  if (req.method !== 'POST') {
    const hidden = PARAMS.map((k) => '<input type="hidden" name="' + k + '" value="' + esc(p[k]) + '">').join('');
    return page('<h1>Allow ' + esc(client.name) + ' to read Aethernet data?</h1><p>' + esc(email) + ' · ' + esc(new URL(p.redirect_uri).host || new URL(p.redirect_uri).protocol) + '</p><form method="post" action="/authorize">' + hidden
      + '<button name="decision" value="deny">Cancel</button><button name="decision" value="allow">Allow</button></form>');
  }
  if (p.decision !== 'allow') return fail('access_denied', 'cancelled');
  const code = randomToken('aeo_');
  await env.TR.prepare('INSERT INTO mcp_codes (code_hash, client_id, email, scope, redirect_uri, challenge, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(await sha256hex(code), client.id, who.email, scope, p.redirect_uri, p.code_challenge, later(CODE_TTL), nowIso()).run();
  return back(p.redirect_uri, { code, state: p.state, iss: origin });
}

function scopeOf(s) {
  const want = String(s || '').split(/\s+/).filter(Boolean);
  if (!want.length) return SCOPES.join(' ');
  return want.every((x) => SCOPES.includes(x)) ? [...new Set(want)].join(' ') : null;
}
const resourceOk = (r, origin) => r === origin + '/mcp' || r === origin || r === origin + '/';

// ---------------------------------------------------------------- token
async function formOf(req) {
  const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  let b;
  if (type === 'application/json') { b = await req.json().catch(() => null); if (!b || typeof b !== 'object') return null; }
  else { const f = await req.formData().catch(() => null); if (!f) return null; b = Object.fromEntries([...f.entries()].filter(([, v]) => typeof v === 'string')); }
  // A client that sends its id as HTTP Basic (client_secret_basic, secret ignored) instead of in the body.
  const m = /^Basic ([A-Za-z0-9+/=]+)$/.exec(req.headers.get('authorization') || '');
  if (!b.client_id && m) { try { const id = decodeURIComponent(atob(m[1]).split(':')[0]); if (id) b.client_id = id; } catch (_) {} }
  return b;
}

async function issue(env, clientId, email, scope) {
  const access = randomToken('aea_'), refresh = randomToken('aer_'), at = nowIso(), T = env.TR;
  await T.batch([
    T.prepare("INSERT INTO mcp_tokens (hash, kind, client_id, email, scope, expires_at, created_at) VALUES (?, 'access', ?, ?, ?, ?, ?)").bind(await sha256hex(access), clientId, email, scope, later(ACCESS_TTL), at),
    T.prepare("INSERT INTO mcp_tokens (hash, kind, client_id, email, scope, expires_at, created_at) VALUES (?, 'refresh', ?, ?, ?, ?, ?)").bind(await sha256hex(refresh), clientId, email, scope, later(REFRESH_TTL), at),
    T.prepare('UPDATE mcp_clients SET last_used_at = ? WHERE id = ?').bind(at, clientId),
    T.prepare('DELETE FROM mcp_tokens WHERE expires_at < ?').bind(at),
    T.prepare('DELETE FROM mcp_codes WHERE expires_at < ?').bind(at),
  ]);
  return json({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL, refresh_token: refresh, scope });
}

export async function token(req, env) {
  const b = await formOf(req);
  if (!b) return oauthError('invalid_request', 'form body required');
  const T = env.TR, at = nowIso();
  if (b.grant_type === 'authorization_code') {
    if (!b.code || !b.client_id || !b.code_verifier) return oauthError('invalid_request', 'code, client_id and code_verifier required');
    const c = await T.prepare('DELETE FROM mcp_codes WHERE code_hash = ? RETURNING *').bind(await sha256hex(String(b.code))).first();
    if (!c || c.expires_at < at || c.client_id !== b.client_id || c.redirect_uri !== b.redirect_uri) return oauthError('invalid_grant', 'code unknown, used, expired or not for this client');
    if ((await s256(String(b.code_verifier))) !== c.challenge) return oauthError('invalid_grant', 'code_verifier does not match');
    if (!(await connectorUser(env, c.email))) return oauthError('invalid_grant', 'no access');
    return issue(env, c.client_id, c.email, c.scope);
  }
  if (b.grant_type === 'refresh_token') {
    if (!b.refresh_token || !b.client_id) return oauthError('invalid_request', 'refresh_token and client_id required');
    const r = await T.prepare("DELETE FROM mcp_tokens WHERE hash = ? AND kind = 'refresh' RETURNING *").bind(await sha256hex(String(b.refresh_token))).first();
    if (!r || r.expires_at < at || r.client_id !== b.client_id) return oauthError('invalid_grant', 'refresh token unknown, used, expired or not for this client');
    if (!(await connectorUser(env, r.email))) return oauthError('invalid_grant', 'no access');
    const scope = b.scope ? scopeOf(b.scope) : r.scope;
    if (!scope || !scope.split(' ').every((s) => r.scope.split(' ').includes(s))) return oauthError('invalid_scope', 'scope wider than granted');
    return issue(env, r.client_id, r.email, scope);
  }
  return oauthError('unsupported_grant_type', 'authorization_code or refresh_token');
}

// The bearer token on an MCP call → { email, client_id, client_name, scope } or null.
export async function bearer(req, env) {
  const m = /^Bearer (aea_[A-Za-z0-9_-]{43})$/.exec(req.headers.get('authorization') || '');
  if (!m) return null;
  const t = await env.TR.prepare("SELECT t.email, t.client_id, t.scope, t.expires_at, c.name AS client_name FROM mcp_tokens t LEFT JOIN mcp_clients c ON c.id = t.client_id WHERE t.hash = ? AND t.kind = 'access'")
    .bind(await sha256hex(m[1])).first();
  if (!t || t.expires_at < nowIso()) return null;
  return t;
}
