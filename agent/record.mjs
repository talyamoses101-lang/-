// Two jobs, both called by the agent:
//   node agent/record.mjs check-send --key KEY --to ADDRESS
//     Right before sending each mail (KEY from tools.mjs mails): re-reads settings. Prints SEND_OK, or STOP and a reason (exit 3).
//     This is how the "stop" button on the site is respected even mid-run.
//   node agent/record.mjs log --file decision.json
//     Writes the decision to Firestore (agent-log, shown on the site) and to agent/memory/decisions.md.
// Add --uid UID for a user other than the owner (from `tools.mjs users`).
// Add --fixture FILE to work offline (no Firestore; log goes to the memory file only).
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { guardrails, cleanText } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureRun = process.argv.includes('--fixture');
// Test runs with synthetic fixtures write their memory to /tmp, so the real memory file stays clean.
const MEMORY = fixtureRun ? '/tmp/decisions-fixture.md' : join(here, 'memory', 'decisions.md');
const MAX_ENTRIES = 50;
const ROUTES = ['gentle', 'end', 'thanks', 'milestone', 'alert', 'goal', 'report', 'none'];
const STATUS = ['sent', 'stopped', 'skipped'];
const ROUTE_HE = { gentle: 'תזכורת עדינה', end: 'תזכורת לקראת סוף השנה', thanks: 'מייל תודה', milestone: 'אחוז מהמעשר', alert: 'התראה על הוצאות', goal: 'הגעה ליעד', report: 'סיכום', none: 'לא לשלוח' };
const [cmd] = process.argv.slice(2);
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const fixture = arg('--fixture');

async function load() {
  if (fixture) { const f = JSON.parse(readFileSync(fixture, 'utf8')); return { docs: f.docs, account: f.account || {}, db: null, uid: null, now: new Date(arg('--now') || f.now) }; }
  const { loadUser } = await import('./fb.mjs');
  return { ...(await loadUser(arg('--uid'))), now: new Date() };
}

if (cmd === 'check-send') {
  const { docs, account, now } = await load();
  if (!arg('--key')) { console.log('STOP: חסר --key'); process.exit(3); }
  const g = guardrails(docs, now, account, arg('--key'));
  const to = (arg('--to') || '').trim();
  const why = g.blocks.map(b => b.why);
  if (!g.to || to.toLowerCase() !== g.to.toLowerCase()) why.push('הכתובת שונה מהכתובת של המשתמשת בהגדרות');
  if (why.length) { console.log('STOP: ' + why.join('; ')); process.exit(3); }
  console.log('SEND_OK ' + g.to);
} else if (cmd === 'log') {
  const d = JSON.parse(readFileSync(arg('--file'), 'utf8'));
  if (!ROUTES.includes(d.route)) throw new Error('route must be one of ' + ROUTES);
  if (!STATUS.includes(d.status)) throw new Error('status must be one of ' + STATUS);
  if (d.status === 'sent' && d.route === 'none') throw new Error('sent needs a real route');
  const key = /^(maaser|living|month|goal|report):[\w:-]{1,60}$/.test(d.key || '') ? d.key : '';
  if (d.status === 'sent' && !key) throw new Error('sent needs the key from tools.mjs mails');
  const topic = { goal: 'goals' }[key.split(':')[0]] || key.split(':')[0];
  const at = new Date().toISOString();
  const entry = {
    id: 'a' + Date.now().toString(36), at, route: d.route, status: d.status, ...(key ? { key, topic } : {}),
    to: d.status === 'sent' ? cleanText(d.to, 120) : '',
    subject: d.status === 'sent' ? cleanText(d.subject, 120) : d.route === 'none' ? 'לא נשלח מייל' : ROUTE_HE[d.route] + ' (לא נשלחה)',
    why: cleanText(d.why, 400),
    plan: cleanText(d.plan, 300), // the agent's note to its next run: what to watch for, when to act
    considered: (d.considered || []).slice(0, 4).map(c => ({ route: ROUTES.includes(c.route) ? c.route : 'none', reason: cleanText(c.reason, 200) })),
  };
  // cleanText drops anything with "@", so the address is validated on its own.
  if (d.status === 'sent') entry.to = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(d.to || '') ? d.to : '';
  const { db, uid, account } = await load();
  if (db) {
    const ref = db.collection('users').doc(uid).collection('budget').doc('agent-log');
    await db.runTransaction(async tx => {
      const cur = (await tx.get(ref)).data() || {};
      const entries = [...(cur.entries || []), entry].slice(-MAX_ENTRIES);
      // sent[key] outlives the 50 entries, so nothing goes out twice. Goals are kept for good, the rest for 400 days.
      const old = new Date(Date.now() - 400 * 864e5).toISOString();
      const sent = Object.fromEntries(Object.entries(cur.sent || {}).filter(([k, v]) => k.startsWith('goal:') || v > old));
      if (entry.status === 'sent') sent[key] = at;
      tx.set(ref, { _k: 'agent-log', entries, lastRun: at, sent });
    });
  }
  mkdirSync(dirname(MEMORY), { recursive: true });
  // The memory file is in git, where anyone invited to the repository can read it. For other users it gets only
  // a short line, with no address, numbers or reasons: those stay in her own agent-log, which only she can read.
  if (account && account.owner === false) {
    const who = createHash('sha256').update(String(uid || 'fixture')).digest('hex').slice(0, 6);
    appendFileSync(MEMORY, `\n## ${at}\n- משתמשת נוספת (${who})\n- מסלול: ${ROUTE_HE[entry.route]} (${entry.route})\n- סטטוס: ${entry.status}\n`);
  } else appendFileSync(MEMORY, `\n## ${at}\n- מסלול: ${ROUTE_HE[entry.route]} (${entry.route})\n${entry.key ? '- מייל: ' + entry.key + '\n' : ''}- סטטוס: ${entry.status}${entry.to ? ' אל ' + entry.to : ''}\n- נימוק: ${entry.why}\n${entry.considered.map(c => `- נשקל: ${ROUTE_HE[c.route]}: ${c.reason}`).join('\n')}${entry.plan ? '\n- הערה לריצה הבאה: ' + entry.plan : ''}\n`);
  console.log('LOGGED ' + entry.id + (db ? ' (Firestore + memory file)' : ' (memory file only)'));
} else {
  console.log('usage: record.mjs check-send --key KEY --to ADDRESS | log --file decision.json  [--fixture FILE]');
  process.exit(2);
}
