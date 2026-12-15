// Firebase Admin connection. The service-account key is NEVER in git:
//   environment variables (see keyFromEnv below), or
//   GOOGLE_APPLICATION_CREDENTIALS = path to the key file outside the repo.
// Which user: BUDGET_UID (preferred: needs only the "Cloud Datastore User" role),
// or BUDGET_EMAIL (also needs read access to Firebase Auth).
import { initializeApp, cert, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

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

export async function whichUser(auth) {
  if (process.env.BUDGET_UID) return { uid: process.env.BUDGET_UID.trim(), email: null }; // address comes from settings.emailTo
  if (process.env.BUDGET_EMAIL) { const u = await auth.getUserByEmail(process.env.BUDGET_EMAIL); return { uid: u.uid, email: u.email }; }
  throw new Error('Set BUDGET_UID or BUDGET_EMAIL');
}

// Read only what the agent needs: settings, month docs, agent-log. Never the living-fund screens' logic.
export async function readDocs(db, uid) {
  const snap = await db.collection('users').doc(uid).collection('budget').get();
  const docs = { settings: {}, months: {}, log: { entries: [], lastRun: null } };
  snap.forEach(d => {
    const v = d.data(), k = d.id;
    if (k === 'settings') docs.settings = v;
    else if (k === 'agent-log') docs.log = { entries: v.entries || [], lastRun: v.lastRun || null };
    else if (k.startsWith('m-')) docs.months[k.slice(2)] = v;
  });
  return docs;
}
