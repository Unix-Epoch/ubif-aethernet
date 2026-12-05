/*
  The Aethernet connector at mcp.aethersp.here: a read-only MCP server (but for the owner's draft PO requests, src/tools.js) that AI clients (Claude, ChatGPT, Cursor, any MCP client) add as a
  remote connector. It reads the tracker D1 (and Waymark's for store names and tags) that Aethernet already fills from store PCs; it never
  talks to Portal and never writes store data. The only rows it writes are its own OAuth clients / codes / tokens and access_log entries.

    GET  /.well-known/oauth-protected-resource[/mcp], /.well-known/oauth-authorization-server   metadata (src/oauth.js)
    POST /register, GET|POST /authorize, POST /token                                          OAuth 2.1 (src/oauth.js)
    POST /mcp                                                                                  MCP (src/mcp.js, tools in src/tools.js)

  Cloudflare Access protects /authorize only (an Access application for mcp.aethersp.here/authorize): that is where a person signs in.
  Everything else is public by design: metadata and registration are open, and /mcp answers only to a bearer token from /token.
  Plan and decisions: the "AI access to Aethernet data" doc. Tests: tracker-worker/test/mcp.test.mjs.
*/
import { authorize, register, token, resourceMetadata, serverMetadata, json, CORS } from './oauth.js';
import { mcp } from './mcp.js';

// Anything unexpected: a generic 500 with a short id; the real error is in the Worker log.
function serverError(e, req) {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(4)), (x) => x.toString(16).padStart(2, '0')).join('');
  console.error('server error ' + id + ' ' + req.method + ' ' + new URL(req.url).pathname + ':', e);
  return json({ error: 'server error (id ' + id + ')' }, 500);
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env); } catch (e) { return serverError(e, req); }
  },
};

async function handle(req, env) {
  const url = new URL(req.url), path = url.pathname, origin = url.origin;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...CORS, 'access-control-max-age': '86400' } });
  if (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp') return json(resourceMetadata(origin));
  if (path === '/.well-known/oauth-authorization-server' || path === '/.well-known/oauth-authorization-server/mcp') return json(serverMetadata(origin));
  if (path === '/register') return req.method === 'POST' ? register(req, env) : json({ error: 'POST only' }, 405);
  if (path === '/authorize') return req.method === 'GET' || req.method === 'POST' ? authorize(req, env) : json({ error: 'GET or POST only' }, 405);
  if (path === '/token') return req.method === 'POST' ? token(req, env) : json({ error: 'POST only' }, 405);
  if (path === '/mcp') return mcp(req, env);
  if (path === '/' && req.method === 'GET') return new Response('Aethernet connector: add ' + origin + '/mcp to your AI app as a custom connector.\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return json({ error: 'not found' }, 404);
}
