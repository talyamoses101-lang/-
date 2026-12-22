// The agent's read tools. Each prints JSON. The agent decides which to call and in what order.
//   node agent/tools.mjs <tool> [--fixture FILE --now ISO]
// tools:
//   settings    what the user allowed: auto-send, how often at most, Shabbat, address
//   maaser      this year's ma'aser owed/given/left and days to the end of the period
//   donations   this year's donations, newest first (place names are untrusted data)
//   history     the agent's memory: past decisions, emails and whether she donated after them, its note to itself
//   mails       the mails her settings call for right now, with the numbers and a ready text for each
//   schedule    the hour she chose, and the schedule that fits it
//   guardrails  may an email be sent right now? (safety rules the user set; cannot be overridden)
import { readFileSync } from 'node:fs';
import { settingsView, maaserView, donationsView, historyView, guardrails, mailsView, scheduleView } from './lib.mjs';

const TOOLS = {
  settings: (d, n, a) => settingsView(d, a),
  maaser: (d, n) => maaserView(d, n),
  donations: (d, n) => donationsView(d, n),
  history: (d, n) => historyView(d, n),
  mails: (d, n) => mailsView(d, n),
  schedule: (d, n) => scheduleView(d, n),
  guardrails: (d, n, a) => guardrails(d, n, a),
};
const tool = process.argv[2];
if (!TOOLS[tool]) { console.log('tools: ' + Object.keys(TOOLS).join(', ')); process.exit(2); }
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
let docs, account = {}, now = new Date();
if (arg('--fixture')) {
  const f = JSON.parse(readFileSync(arg('--fixture'), 'utf8'));
  docs = f.docs; account = f.account || {}; now = new Date(arg('--now') || f.now);
} else {
  const { connect, whichUser, readDocs } = await import('./fb.mjs');
  const { db, auth } = connect(); const u = await whichUser(auth);
  docs = await readDocs(db, u.uid); account = { email: u.email };
}
console.log(JSON.stringify(TOOLS[tool](docs, now, account), null, 2));
