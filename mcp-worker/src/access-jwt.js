/*
  Cloudflare Access sign-in for the connector's /authorize page (the only path Access sits in front of; the MCP endpoint uses OAuth bearer tokens).
  Same check as the admin site (admin-worker/src/index.js verify): Cf-Access-Jwt-Assertion, RS256 against the team's certs, audience = POLICY_AUD,
  issuer = the team domain, not expired. No token, a bad one, or Access not configured (TEAM_DOMAIN / POLICY_AUD empty) → an Error.
  Local testing only: LOCAL_TEST set and a localhost request → the email in ?as= (or 'local-test').
*/
const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const parse = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));
let certs = null, certsAt = 0;

export const AUTH_MESSAGES = new Set(["Cloudflare Access isn't set up for this site yet.", 'Sign in through Cloudflare Access.', 'Unexpected token.', 'Unknown signing key.', 'Not signed in.']);

export async function accessEmail(req, env) {
  const url = new URL(req.url);
  if (env.LOCAL_TEST && /^(localhost|127\.0\.0\.1)$/.test(url.hostname)) return String(url.searchParams.get('as') || 'local-test').toLowerCase();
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
  return String(body.email || '').toLowerCase();
}
