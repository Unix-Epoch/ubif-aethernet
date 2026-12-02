// Makes the connector's own key for work order notes (src/notes.js) and prints it for the Worker secret AI_KEY:
//   node scripts/new-key.mjs | npx wrangler secret put AI_KEY
// The private key goes to stdout only (into the secret); the code the admin site will show for "AI connector" goes to stderr.
// A new key is a new connected program: approve it again on the admin site, and remove the old one there.
import { b64u, newKeyPair, exportPrivate } from '../../tracker-worker/src/crypto.js';
import { fingerprint } from '../src/notes.js';

const kp = await newKeyPair();
process.stdout.write(b64u(await exportPrivate(kp.privateKey)) + '\n');
process.stderr.write('AI connector code: ' + await fingerprint(kp.publicJwk) + '\n');
