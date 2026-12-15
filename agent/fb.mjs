// Firebase Admin connection. The service-account key is NEVER in git:
//   FIREBASE_SA_KEY = the key JSON itself (cloud secret), or
//   GOOGLE_APPLICATION_CREDENTIALS = path to the key file outside the repo.
// Which user: BUDGET_UID (preferred: needs only the "Cloud Datastore User" role),
// or BUDGET_EMAIL (also needs read access to Firebase Auth).
import { initializeApp, cert, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

export function connect() {
  const raw = process.env.FIREBASE_SA_KEY;
  initializeApp({ credential: raw ? cert(JSON.parse(raw)) : applicationDefault(), projectId: 'budget-ad361' });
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
