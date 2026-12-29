// Firebase Admin connection. The service-account key is NEVER in git:
//   environment variables (see keyFromEnv below), or
//   GOOGLE_APPLICATION_CREDENTIALS = path to the key file outside the repo.
// Which user: BUDGET_UID (preferred: needs only the "Cloud Datastore User" role),
// or BUDGET_EMAIL (also needs read access to Firebase Auth).
import { initializeApp, cert, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { agentOn, pickUsers } from './lib.mjs';

// Accepts the key in any of these forms (settings screens often refuse multi-line values):
//   FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY  (two one-line values copied from the JSON file)
//   FIREBASE_SA_KEY = the JSON, plain, wrapped in quotes, or base64
export function keyFromEnv(env = process.env) {
  const unq = v => String(v || '').trim().replace(/^(['"])([\s\S]*)\1$/, '$2');
  const DEFAULT_EMAIL = 'reminder-agent@budget-ad361.iam.gserviceaccount.com';
  // Find the PEM key anywhere in a value: a bare key, a quoted key, a pasted `"private_key": "..."` line, or a whole JSON.
  const pem = v => {
    const t = String(v || '').replace(/\\n/g, '\n');
    const m = t.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/);
    return m ? m[0].replace(/\r/g, '') + '\n' : null;
  };
  const emailIn = v => (String(v || '').match(/[\w.+-]+@[\w-]+\.iam\.gserviceaccount\.com/) || [])[0];
  let sa = unq(env.FIREBASE_SA_KEY);
  if (sa && !sa.includes('PRIVATE KEY') && !sa.startsWith('{')) { try { sa = Buffer.from(sa, 'base64').toString('utf8'); } catch {} }
  const privateKey = pem(env.FIREBASE_PRIVATE_KEY) || pem(sa);
  if (!privateKey) return null;
  const clientEmail = emailIn(env.FIREBASE_CLIENT_EMAIL) || emailIn(sa) || DEFAULT_EMAIL;
  return { projectId: 'budget-ad361', clientEmail, privateKey };
}

export function connect() {
  const k = keyFromEnv();
  initializeApp({ credential: k ? cert(k) : applicationDefault(), projectId: 'budget-ad361' });
  return { db: getFirestore(), auth: getAuth() };
}

export const ownerUid = () => String(process.env.BUDGET_UID || '').trim();
const UID = /^[A-Za-z0-9_-]{1,128}$/;

// Which user this command is about: --uid from the command line (one of the users `tools.mjs users` listed),
// or else the owner (BUDGET_UID / BUDGET_EMAIL).
export async function whichUser(auth, uidArg) {
  if (uidArg) { if (!UID.test(uidArg)) throw new Error('bad --uid'); return { uid: uidArg, email: null }; }
  if (process.env.BUDGET_UID) return { uid: process.env.BUDGET_UID.trim(), email: null }; // address comes from settings.emailTo
  if (process.env.BUDGET_EMAIL) { const u = await auth.getUserByEmail(process.env.BUDGET_EMAIL); return { uid: u.uid, email: u.email }; }
  throw new Error('Set BUDGET_UID or BUDGET_EMAIL');
}

// Read only what the agent needs: settings, month docs, agent-log.
export async function readDocs(db, uid) {
  const snap = await db.collection('users').doc(uid).collection('budget').get();
  const docs = { settings: {}, months: {}, log: { entries: [], lastRun: null, sent: {} } };
  snap.forEach(d => {
    const v = d.data(), k = d.id;
    if (k === 'settings') docs.settings = v;
    else if (k === 'agent-log') docs.log = { ...v, entries: v.entries || [], lastRun: v.lastRun || null, sent: v.sent || {} };
    else if (k.startsWith('m-')) docs.months[k.slice(2)] = v;
  });
  return docs;
}

// Everything a command needs about one user. account.owner === false for any other user: the agent may then
// mail only her verified sign-in address (settings.accountEmail), and at most DAILY_CAP mails a day.
export async function loadUser(uidArg) {
  const { db, auth } = connect(); const u = await whichUser(auth, uidArg);
  const docs = await readDocs(db, u.uid);
  const owner = !uidArg || (!!ownerUid() && u.uid === ownerUid());
  return { db, uid: u.uid, docs, account: { email: u.email, owner } };
}

// Who the agent works for: users who turned on mails (settings.emailAuto), and users for whom it only prepares things
// on the site (agentOn in lib.mjs). At most `max` per run, so a fault can't reach everyone: the owner and mails come first.
export async function activeUsers(max = 25) {
  const { db } = connect();
  const out = [];
  for (const ref of await db.collection('users').listDocuments()) {
    const st = (await ref.collection('budget').doc('settings').get()).data(), owner = !!ownerUid() && ref.id === ownerUid();
    if (st) out.push({ uid: ref.id, owner, mails: st.emailAuto === true, site: agentOn(st, owner), hasAddress: !!(owner ? (st.emailTo || st.accountEmail) : st.accountEmail) });
  }
  return pickUsers(out, max);
}
