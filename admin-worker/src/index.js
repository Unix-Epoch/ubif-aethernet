/*
  Aethernet admin site. Served at admin.aethersp.here (and aethernet-admin.<account>.workers.dev)
  with Cloudflare Access in front of the whole hostname; the Waymark Worker that stores
  use is separate and untouched.

  Every request must carry a valid Cloudflare Access token (Cf-Access-Jwt-Assertion,
  RS256, checked against the team's certs, audience = POLICY_AUD, not expired). No
  token, a bad one, or Access not configured yet (TEAM_DOMAIN / POLICY_AUD empty)
  → 403. So the site shows nothing until Access is on, even if it's deployed first.

    GET  /            the admin app (one page)
    *    /api/…       the shared admin routes (worker/src/index.js adminApi): feedback,
                      usage, stores, auto-rules, store/:store
    *    /api/tracker/…  the work order tracker (tracker-worker/src/index.js trackerAdmin),
                      as the signed-in Access user; needs the TR binding

  Per-person access (Oct 17, 2026): after the Access check, every /api/… and /metrics… request goes
  through one gate (tracker-worker/src/access.js): route → page, deny by default, store scope, developers
  (TRACKER_OWNERS) bypass. Refusals are 403 { error, page } and an access_log 'denied' row. Pages
  are only drawn for what GET /api/tracker/me says the person has.
    GET  /m, /m/…    Linkpearl, the phone app (src/m.js; data from /api/m/home, tracker-worker/src/mobile.js); developers only for now
    GET  /esc.js         HTML escaping shared by the page's modules (src/esc.js)
    GET  /metrics-ui.js  the Metrics page (loaded by page.js on first use; data from /api/tracker/metrics)
    GET  /rulegraph.js, /assize-rules.js   the rule graph interpreter and Assize's rules engine as browser modules
                      (page 'rules'; the same files the tracker Worker imports and build.py inlines into Aethernet)
    GET  /rules-ui.js    the Assize rules editor (page 'rules'; loaded by page.js on first use); ?part=<name> is one of its
                      other modules (src/rules-ui/: style, words, state, edit, canvas, side, compare)
    GET  /retrace-ui.js  the Retrace page (page 'retrace'; loaded by page.js on first use; data from /api/tracker/retrace/…)
  Every request here is counted by area with its D1 rows (tracker-worker/src/usage.js; the top of the Usage page); the counter's reads
  (GET /api/tracker/usage-load) aren't.
  Every non-GET/HEAD request must be same-origin (Sec-Fetch-Site, or Origin when that header is absent) with a JSON body: sameSiteCheck below.
  Local testing only: `wrangler dev --var LOCAL_TEST:1` lets requests to localhost in.
*/
import { adminApi, errorId } from '../../worker/src/index.js';
import { trackerAdmin } from '../../tracker-worker/src/index.js';
import { accessOf, check } from '../../tracker-worker/src/access.js';
import { meter } from '../../tracker-worker/src/usage.js';
import { PAGE } from './page.js';
import { shell as mShell } from './m.js';
import { homeApi } from '../../tracker-worker/src/mobile.js';
import CRYPTO_SRC from '../../tracker-worker/src/crypto.js';
import WORDS from './words.txt';
import ESC_SRC from './esc.js' with { type: 'text' };
import TRACKER_UI from './tracker-ui.js';
import METRICS_UI from './metrics-ui.js';
import RULES_UI from './rules-ui.js';
import RETRACE_UI from './retrace-ui.js';
// The rules editor's other modules (src/rules-ui/): imported by rules-ui.js as /rules-ui.js?part=<name>, so they sit behind the same
// gate line as the editor itself.
import RULES_STYLE from './rules-ui/style.js' with { type: 'text' };
import RULES_WORDS from './rules-ui/words.js' with { type: 'text' };
import RULES_STATE from './rules-ui/state.js' with { type: 'text' };
import RULES_EDIT from './rules-ui/edit.js' with { type: 'text' };
import RULES_CANVAS from './rules-ui/canvas.js' with { type: 'text' };
import RULES_SIDE from './rules-ui/side.js' with { type: 'text' };
import RULES_COMPARE from './rules-ui/compare.js' with { type: 'text' };
// Assize's rules engine and the graph interpreter, as text for the page (the Assize rules editor runs them in the
// browser); the tracker Worker imports the same files as code.
import RULEGRAPH_SRC from '../../tracker-worker/src/rulegraph.js' with { type: 'text' };
import ASSIZE_RULES_SRC from '../../tracker-worker/src/assize-rules.js' with { type: 'text' };
const RULES_PARTS = { style: RULES_STYLE, words: RULES_WORDS, state: RULES_STATE, edit: RULES_EDIT, canvas: RULES_CANVAS, side: RULES_SIDE, compare: RULES_COMPARE };
const SHARED = { '/rulegraph.js': RULEGRAPH_SRC, '/assize-rules.js': ASSIZE_RULES_SRC, '/rules-ui.js': RULES_UI, '/retrace-ui.js': RETRACE_UI };

const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const parse = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));
let certs = null, certsAt = 0;

async function verify(req, env) {
  const url = new URL(req.url);
  if (env.LOCAL_TEST && /^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return { email: new URL(req.url).searchParams.get('as') || (req.headers.get('cookie') || '').match(/(?:^|; )as=([^;]+)/)?.[1] || 'local-test' }; // ?as= / cookie as=: act as someone else (local only)
  if (!env.TEAM_DOMAIN || !env.POLICY_AUD) throw new Error("Cloudflare Access isn't set up for this site yet.");
  const token = req.headers.get('cf-access-jwt-assertion');
  if (!token) throw new Error('Sign in through Cloudflare Access.');
  const [h, p, sig] = token.split('.');
  const head = parse(h), body = parse(p);
  if (head.alg !== 'RS256') throw new Error('Unexpected token.');
  if (!certs || Date.now() - certsAt > 3600000) {
    const r = await fetch('https://' + env.TEAM_DOMAIN + '/cdn-cgi/access/certs');
    certs = (await r.json()).keys; certsAt = Date.now();
  }
  const jwk = certs.find((k) => k.kid === head.kid);
  if (!jwk) throw new Error('Unknown signing key.');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(sig), new TextEncoder().encode(h + '.' + p));
  const aud = Array.isArray(body.aud) ? body.aud : [body.aud];
  if (!ok || !aud.includes(env.POLICY_AUD) || !(body.exp * 1000 > Date.now()) || body.iss !== 'https://' + env.TEAM_DOMAIN) throw new Error('Not signed in.');
  return { email: body.email };
}

const deny = (why) => new Response(why, { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

// Cross-site request protection. The site's only credential is the Access cookie/header, which a browser attaches to any request to this
// host, so every state-changing request must provably come from this site's own page: Sec-Fetch-Site same-origin (browsers set it and
// pages can't forge it); or, from a client that doesn't send it, an Origin equal to this site's origin. Neither header = refused (the
// page's own fetches always send Origin on non-GET). Anything with a body must be application/json, which a cross-site form can't send
// without a CORS preflight this site never grants. GET/HEAD are untouched (they change nothing).
const jsonError = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
export function sameSiteCheck(req) {
  if (req.method === 'GET' || req.method === 'HEAD') return null;
  const sfs = req.headers.get('sec-fetch-site'), origin = req.headers.get('origin');
  const own = new URL(req.url).origin;
  const ok = sfs != null ? sfs === 'same-origin' : origin != null && origin === own;
  if (!ok) return jsonError(403, 'cross-site request refused');
  const len = req.headers.get('content-length');
  if (req.body !== null && len !== '0') {
    const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') return jsonError(403, 'request body must be application/json');
  }
  return null;
}

export default {
  // Counted by area with its D1 rows, into the tracker's usage tables (tracker-worker/src/usage.js); a counter problem never reaches the request.
  async fetch(req, env, ctx) {
    const m = meter(env, req);
    try { return await handle(req, m.env); } catch (e) { return apiError(e, req, new URL(req.url)); } finally { await m.done(ctx); }
  },
};

// verify() throws only these on purpose; anything else (a malformed token's parse error, a failed certs fetch) gets a generic answer.
const AUTH_MESSAGES = new Set(["Cloudflare Access isn't set up for this site yet.", 'Sign in through Cloudflare Access.', 'Unexpected token.', 'Unknown signing key.', 'Not signed in.']);

async function handle(req, env) {
  const xsite = sameSiteCheck(req);
  if (xsite) return xsite;
  let who;
  try { who = await verify(req, env); } catch (e) { return deny(AUTH_MESSAGES.has(e && e.message) ? e.message : 'Not signed in.'); }
  const url = new URL(req.url);
  if (url.pathname === '/' || url.pathname === '/index.html') {
    // The page's one inline <script> carries a per-response nonce, so script-src needs no 'unsafe-inline': a script that gets into the
    // markup through a stored value has no nonce and doesn't run. Everything else loads from this site ('self'); the page has no inline handlers.
    const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
    const html = PAGE.replace('__EMAIL__', () => String(who.email || '').replace(/[<>&"]/g, '')).replace('<script>', () => '<script nonce="' + nonce + '">');
    return new Response(html, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'; script-src 'self' 'nonce-" + nonce + "'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://assets.asurion-ui.my.asurion53.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" } });
  }
  // The tracker's encryption, as a module for the page (unlocking happens in the browser).
  if (url.pathname === '/crypto.js') return new Response(CRYPTO_SRC, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
  // The shared HTML escaping the page's modules import (nothing private in it).
  if (url.pathname === '/esc.js') return new Response(ESC_SRC, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
  if (url.pathname === '/tracker-ui.js') return new Response(TRACKER_UI, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
  if (url.pathname === '/words.txt') return new Response(WORDS, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'max-age=86400' } });
  const isM = url.pathname === '/m' || url.pathname.startsWith('/m/');
  if (!url.pathname.startsWith('/api/') && !url.pathname.startsWith('/metrics') && !SHARED[url.pathname] && !isM) return new Response('Not found', { status: 404 });
  // The access gate: nothing below runs for a route, page or store this person wasn't given.
  if (!env.TR) return new Response(JSON.stringify({ error: 'tracker database not bound' }), { status: 503, headers: { 'content-type': 'application/json' } });
  const me = await accessOf(env, who.email);
  const denied = await check(env, me, who.email, req.method, url.pathname, url.search);
  if (denied) return new Response(JSON.stringify(denied), { status: 403, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  // Linkpearl (the phone app): the shell, then its data (GET /api/m/home). Same gate: developers only for now.
  if (isM) return mShell(url.pathname);
  if (url.pathname === '/api/m/home') {
    try { const now = env.LOCAL_TEST && Number(url.searchParams.get('now')) > 0 ? Number(url.searchParams.get('now')) : undefined; return await homeApi(req, env, url, me, { now }); } // ?now= (ms): local testing only
    catch (e) { return apiError(e, req, url); }
  }
  // The Metrics page's own script: after the gate, so only people with page 'metrics' get it.
  if (url.pathname === '/metrics-ui.js') return new Response(METRICS_UI, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
  // The Assize rules editor and its engine (page 'rules'): import * as RG from '/rulegraph.js'; import { makeRules } from '/assize-rules.js'.
  // The Retrace page (page 'retrace'), the same way.
  if (url.pathname === '/rules-ui.js' && url.searchParams.has('part')) {
    const part = RULES_PARTS[url.searchParams.get('part')];
    return part ? new Response(part, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } }) : new Response('Not found', { status: 404 });
  }
  if (SHARED[url.pathname]) return new Response(SHARED[url.pathname], { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
  if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 });
  // The next public version (status.json's latest, minor + 1): the default "fixed in" for quoting a report.
  if (url.pathname === '/api/next-version') {
    try {
      const st = await (await fetch('https://gist.githubusercontent.com/Unix-Epoch/0cf4560c4f26d8ff9091a10068fd3464/raw/status.json?t=' + Date.now())).json();
      const [x, y] = String(st.latest.version).split('.').map(Number);
      return new Response(JSON.stringify({ latest: st.latest.version, next: x + '.' + (y + 1) + '.0' }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    } catch (e) { return new Response(JSON.stringify({ next: '' }), { headers: { 'content-type': 'application/json' } }); }
  }
  if (url.pathname.startsWith('/api/tracker/')) {
    try { return await trackerAdmin(req, env, url, url.pathname.replace(/^\/api\/tracker/, ''), who.email, me); }
    catch (e) { return apiError(e, req, url); }
  }
  if (url.pathname.startsWith('/api/')) {
    try {
      const res = await adminApi(req, env, url, url.pathname.replace(/^\/api/, ''), me);
      const h = new Headers(res.headers); h.set('cache-control', 'no-store'); h.delete('access-control-allow-origin');
      return new Response(res.body, { status: res.status, headers: h });
    } catch (e) { return apiError(e, req, url); }
  }
  return new Response('Not found', { status: 404 });
}

// Deliberate 4xx answers (a thrown error carrying a status below 500, bad JSON, an oversized body) keep their message; anything else
// is a generic message with a short id, and the real error goes to the Workers log under that id.
function apiError(e, req, url) {
  const h = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  if (e && e.status >= 400 && e.status < 500) return new Response(JSON.stringify({ error: e.message }), { status: e.status, headers: h });
  if (e instanceof SyntaxError) return new Response(JSON.stringify({ error: 'bad JSON' }), { status: 400, headers: h });
  if (e && e.message === 'too large') return new Response(JSON.stringify({ error: 'too large' }), { status: 400, headers: h });
  return new Response(JSON.stringify({ error: 'internal error', id: errorId(e, req.method + ' ' + url.pathname) }), { status: 500, headers: h });
}
