// Step 1 of a run: print the facts the agent decides on, as JSON.
//   node agent/state.mjs                      -> reads Firestore
//   node agent/state.mjs --fixture FILE [--now ISO]  -> synthetic data, offline
import { readFileSync } from 'node:fs';
import { buildFacts } from './lib.mjs';

const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const now = arg('--now') ? new Date(arg('--now')) : new Date();
let docs, account;
if (arg('--fixture')) {
  const f = JSON.parse(readFileSync(arg('--fixture'), 'utf8'));
  docs = f.docs; account = f.account || {};
} else {
  const { connect, whichUser, readDocs } = await import('./fb.mjs');
  const { db, auth } = connect();
  const u = await whichUser(auth);
  docs = await readDocs(db, u.uid); account = { email: u.email };
}
console.log(JSON.stringify(buildFacts(docs, now, account), null, 2));
