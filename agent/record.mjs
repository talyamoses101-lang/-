// Called by the agent:
//   node agent/record.mjs check-send --key KEY --to ADDRESS
//     Right before sending each mail (KEY from tools.mjs mails): re-reads settings. Prints SEND_OK, or STOP and a reason (exit 3).
//     This is how the "stop" button on the site is respected even mid-run.
//   node agent/record.mjs seen
//     The agent chose a later date and nothing changed: only updates the time of the last check.
//   node agent/record.mjs log --file decision.json
//     action: mail (default), draft, reminder, plan (a proposal for a month) or wait. next: { date, why } = when to decide again.
//     Writes the decision to Firestore (agent-log, shown on the site) and to agent/memory/decisions.md.
// Add --uid UID for a user other than the owner (from `tools.mjs users`).
// Add --fixture FILE to work offline (no Firestore; log goes to the memory file only).
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { guardrails, cleanText, reminderView, actionsView, maaserView, nextOk, stateKey, dueView, siteBlocks, makePlan, strayNumbers } from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureRun = process.argv.includes('--fixture');
// Test runs with synthetic fixtures write their memory to /tmp, so the real memory file stays clean.
const MEMORY = fixtureRun ? '/tmp/decisions-fixture.md' : join(here, 'memory', 'decisions.md');
const MAX_ENTRIES = 50;
const ROUTES = ['gentle', 'end', 'thanks', 'milestone', 'alert', 'goal', 'report', 'none'];
const STATUS = ['sent', 'done', 'stopped', 'skipped']; // done: a draft or a reminder was left for her on the site
const ACTIONS = ['mail', 'draft', 'reminder', 'plan', 'wait'];
const ACTION_HE = { mail: 'מייל', draft: 'טיוטה לאישור', reminder: 'תזכורת לתאריך', plan: 'הצעה לחודש', wait: 'לחכות' };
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
} else if (cmd === 'seen') {
  const { docs, account, now, db, uid } = await load();
  const d = dueView(docs, now, account);
  if (d.check) { console.log('STOP: צריך בדיקה מלאה: ' + d.why); process.exit(3); }
  if (db) await db.collection('users').doc(uid).collection('budget').doc('agent-log').set({ _k: 'agent-log', lastRun: now.toISOString() }, { merge: true });
  console.log('SEEN: ' + d.why);
} else if (cmd === 'log') {
  const d = JSON.parse(readFileSync(arg('--file'), 'utf8'));
  if (!ROUTES.includes(d.route)) throw new Error('route must be one of ' + ROUTES);
  if (!STATUS.includes(d.status)) throw new Error('status must be one of ' + STATUS);
  if (d.status === 'sent' && d.route === 'none') throw new Error('sent needs a real route');
  const action = d.action || (d.status === 'sent' || d.status === 'stopped' ? 'mail' : 'wait');
  if (!ACTIONS.includes(action)) throw new Error('action must be one of ' + ACTIONS);
  if ((d.status === 'done') !== ['draft', 'reminder', 'plan'].includes(action) || (d.status === 'sent' && action !== 'mail')) throw new Error('status done goes with draft, reminder or plan; sent goes with mail');
  const { db, uid, account, docs, now } = await load();
  // Leaving a draft or a reminder happens here, so the rules are enforced here.
  let draft = null;
  if (action === 'draft') {
    const may = actionsView(docs, now, account).draft;
    if (!may.allowed) throw new Error('draft not allowed: ' + may.why);
    draft = { key: may.key, subject: cleanText(d.subject, 120), paragraphs: (Array.isArray(d.paragraphs) ? d.paragraphs : []).slice(0, 5).map(p => cleanText(p, 400)).filter(Boolean), left: maaserView(docs, now).left };
    if (!draft.subject || !draft.paragraphs.length) throw new Error('a draft needs subject and paragraphs, without links');
    d.key = draft.key;
  }
  if (action === 'reminder') {
    const may = reminderView(docs, now, account, d.date || '');
    if (!may.allowed) throw new Error('reminder not allowed: ' + may.blocks.map(b => b.why).join('; '));
    d.key = 'maaser:remind';
  }
  let plan = null;
  if (action === 'plan') {
    const b = siteBlocks(docs, now, account);
    if (b.length) throw new Error('plan not allowed: ' + b[0].why);
    plan = makePlan(docs, now, d.proposal);
    const odd = strayNumbers(docs, now, plan);
    if (odd.length && !process.argv.includes('--numbers-checked')) throw new Error('these numbers are not in the data: ' + odd.join(', ') + '. Check how you got each one. If all are right, run again with --numbers-checked');
  }
  if (d.next && !nextOk(docs, now, d.next.date)) throw new Error('next.date must be between ' + Object.values(actionsView(docs, now, account).nextCheck).join(' and '));
  const key = /^(maaser|living|month|goal|report):[\w:-]{1,60}$/.test(d.key || '') ? d.key : '';
  if (d.status === 'sent' && !key) throw new Error('sent needs the key from tools.mjs mails');
  const topic = { goal: 'goals' }[key.split(':')[0]] || key.split(':')[0];
  const at = now.toISOString();
  const entry = {
    id: 'a' + Date.now().toString(36), at, action, route: d.route, status: d.status, ...(key ? { key, topic } : {}),
    to: d.status === 'sent' ? cleanText(d.to, 120) : '',
    subject: d.status === 'sent' ? cleanText(d.subject, 120) : draft ? draft.subject : plan ? plan.month : action === 'reminder' ? 'לתרום את יתרת המעשר, ' + +d.date.slice(8) + '.' + +d.date.slice(5, 7) : d.route === 'none' ? 'לא נשלח מייל' : ROUTE_HE[d.route] + ' (לא נשלחה)',
    why: cleanText(d.why, 400),
    plan: cleanText(d.plan, 300), // the agent's note to its next run: what to watch for, when to act
    considered: (d.considered || []).slice(0, 4).map(c => ({ route: ROUTES.includes(c.route) ? c.route : 'none', reason: cleanText(c.reason, 200) })),
  };
  // cleanText drops anything with "@", so the address is validated on its own.
  if (d.status === 'sent') entry.to = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(d.to || '') ? d.to : '';
  if (db) {
    const ref = db.collection('users').doc(uid).collection('budget').doc('agent-log');
    await db.runTransaction(async tx => {
      const cur = (await tx.get(ref)).data() || {};
      const entries = [...(cur.entries || []), entry].slice(-MAX_ENTRIES);
      // sent[key] outlives the 50 entries, so nothing goes out twice. Goals are kept for good, the rest for 400 days.
      const old = new Date(Date.now() - 400 * 864e5).toISOString();
      const sent = Object.fromEntries(Object.entries(cur.sent || {}).filter(([k, v]) => k.startsWith('goal:') || v > old));
      if (entry.status === 'sent') sent[key] = at;
      tx.set(ref, { ...cur, _k: 'agent-log', entries, lastRun: at, sent,
        ...(draft ? { draft: { ...draft, at } } : {}), ...(plan ? { plan: { ...plan, at } } : {}), ...(action === 'reminder' ? { cal: { date: d.date, at } } : {}),
        ...(d.next ? { next: { date: d.next.date, why: cleanText(d.next.why, 200), at, state: stateKey(docs, now) } } : {}) });
    });
  }
  mkdirSync(dirname(MEMORY), { recursive: true });
  // The memory file is in git, where anyone invited to the repository can read it. For other users it gets only
  // a short line, with no address, numbers or reasons: those stay in her own agent-log, which only she can read.
  if (account && account.owner === false) {
    const who = createHash('sha256').update(String(uid || 'fixture')).digest('hex').slice(0, 6);
    appendFileSync(MEMORY, `\n## ${at}\n- משתמשת נוספת (${who})\n- מסלול: ${ROUTE_HE[entry.route]} (${entry.route})\n- סטטוס: ${entry.status}\n`);
  } else appendFileSync(MEMORY, `\n## ${at}\n- פעולה: ${ACTION_HE[action]}\n- מסלול: ${ROUTE_HE[entry.route]} (${entry.route})\n${entry.key ? '- מייל: ' + entry.key + '\n' : ''}- סטטוס: ${entry.status}${entry.to ? ' אל ' + entry.to : ''}\n- נימוק: ${entry.why}\n${entry.considered.map(c => `- נשקל: ${ROUTE_HE[c.route]}: ${c.reason}`).join('\n')}${entry.plan ? '\n- הערה לריצה הבאה: ' + entry.plan : ''}${d.next ? `\n- הבדיקה הבאה: ${d.next.date}. ${cleanText(d.next.why, 200)}` : ''}\n`);
  console.log('LOGGED ' + entry.id + (db ? ' (Firestore + memory file)' : ' (memory file only)'));
} else {
  console.log('usage: record.mjs check-send --key KEY --to ADDRESS | log --file decision.json  [--fixture FILE]');
  process.exit(2);
}
