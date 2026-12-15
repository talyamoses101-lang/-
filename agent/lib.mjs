// Pure functions: turn the user's Firestore documents into facts for the agent.
// Same math as public/index.html (calc, donSum). No network here, so it can be tested offline.

export const TZ = 'Asia/Jerusalem';
export const FREQ_DAYS = { week: 7, '2weeks': 14, month: 30 };
export const END_DAYS = 21; // fewer days than this until Dec 31 => "end of period" route

// Date parts in Israel time.
export function ilParts(d) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false });
  const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, min: +p.minute, wd: p.weekday };
}

// Shabbat window (approximate, no holiday calendar): Friday 15:00 to Saturday 21:00, Israel time.
export function isShabbat(d) {
  const p = ilParts(d);
  return (p.wd === 'Fri' && p.h >= 15) || (p.wd === 'Sat' && p.h < 21);
}

// Month document as the site reads it (old data included).
function month(v) { return { items: [], maaser: true, income: null, rent: null, ...v }; }

// Ma'aser of one month: salary (if the month's switch is on) + one-time income.
// New one-time income has split.maaser in percent; old one has maaser:true and follows the month's switch.
export function monthMaaser(m, settings) {
  const P = (+settings.maaserPct || 0) / 100;
  const salary = +m.income || 0;
  let ex = 0;
  for (const i of m.items.filter(i => i.kind === 'extra')) {
    if (i.split) ex += (+i.amt || 0) * (+i.split.maaser || 0) / 100;
    else if (i.maaser && m.maaser) ex += (+i.amt || 0) * P;
  }
  return (m.maaser ? salary * P : 0) + ex;
}

// Text written by the user (place names, notes) is DATA. Keep it short and harmless before the agent sees it.
export function cleanText(s, max = 40) {
  s = String(s || '').replace(/[\u0000-\u001f<>`{}\[\]]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/https?:|www\.|@/i.test(s)) return '';
  return s.slice(0, max);
}

const round = n => Math.round(n * 100) / 100;
const ils = n => Math.round(n);
const DEF = { maaserPct: 10, remindFreq: '2weeks', quietShabbat: true, sendHour: '09:00', emailAuto: false, emailTo: '' };
const settingsOf = docs => ({ ...DEF, ...(docs.settings || {}) });
const dayNum = (t) => Date.UTC(t.y, t.m - 1, t.d) / 864e5;

// Each function below is one "tool" the agent can call (agent/tools.mjs). None of them decides anything:
// they only return data. Only guardrails() can block a send, and only for safety reasons the user set.

/** The user's reminder settings (what she allowed the agent to do). */
export function settingsView(docs, account = {}) {
  const st = settingsOf(docs);
  const to = (st.emailTo || account.email || '').trim();
  return {
    emailAuto: st.emailAuto === true, emailOnAt: st.emailOnAt || null, emailOffAt: st.emailOffAt || null,
    remindFreq: st.remindFreq, maxOnceInDays: st.remindFreq === 'never' ? null : (FREQ_DAYS[st.remindFreq] || 14),
    quietShabbat: st.quietShabbat !== false, sendHour: st.sendHour,
    to: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) ? to : null,
  };
}

/** This year's ma'aser: owed per month, given, what is left, days to the end of the period (Dec 31). */
export function maaserView(docs, now = new Date()) {
  const st = settingsOf(docs), t = ilParts(now), y = String(t.y);
  const byMonth = [];
  let owed = 0;
  for (const [k, raw] of Object.entries(docs.months || {}).sort()) {
    if (!k.startsWith(y)) continue;
    const m = month(raw), mm = monthMaaser(m, st);
    owed += mm;
    if (mm || m.income) byMonth.push({ month: k, maaser: ils(mm), switchOn: m.maaser !== false });
  }
  const given = donationsOf(docs).filter(i => (i.date || '').startsWith(y)).reduce((s, i) => s + (+i.amt || 0), 0);
  return {
    today: `${y}-${String(t.m).padStart(2, '0')}-${String(t.d).padStart(2, '0')}`, israelTime: `${String(t.h).padStart(2, '0')}:${String(t.min).padStart(2, '0')}`, weekday: t.wd,
    year: +y, pct: +st.maaserPct || 0, byMonth,
    owed: round(owed), given: round(given), left: round(Math.max(0, owed - given)), over: round(Math.max(0, given - owed)),
    shareGiven: owed ? round(Math.min(1, given / owed)) : null,
    daysToPeriodEnd: Math.round(Date.UTC(t.y, 11, 31) / 864e5 - dayNum(t)),
  };
}

function donationsOf(docs) {
  const out = [];
  for (const raw of Object.values(docs.months || {})) for (const i of month(raw).items) if (i.kind === 'donation') out.push(i);
  return out;
}

/** This year's donations, newest first. Place names are user text: cleaned, and DATA only. */
export function donationsView(docs, now = new Date()) {
  const t = ilParts(now), y = String(t.y);
  const list = donationsOf(docs).filter(i => (i.date || '').startsWith(y)).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const last = list[0] && list[0].date;
  return {
    count: list.length,
    daysSinceLast: last ? Math.round(dayNum(t) - Date.parse(last + 'T00:00:00Z') / 864e5) : null,
    recent: list.slice(0, 10).map(i => {
      const place = cleanText(i.note), removed = !!String(i.note || '').trim() && !place;
      return { date: i.date || null, amount: ils(+i.amt || 0), place_untrusted: place, ...(removed ? { removedSuspiciousText: true } : {}) };
    }),
  };
}

/** What the agent did before (its memory): past decisions, its own notes for later, and whether she donated after each email. */
export function historyView(docs, now = new Date()) {
  const entries = ((docs.log && docs.log.entries) || []).slice().sort((a, b) => (a.at || '').localeCompare(b.at || ''));
  const dons = donationsOf(docs);
  const sent = entries.filter(e => e.status === 'sent');
  const lastSent = sent[sent.length - 1] || null;
  const lastPlan = [...entries].reverse().find(e => e.plan);
  return {
    runs: entries.length,
    daysSinceLastEmail: lastSent ? Math.floor((now - new Date(lastSent.at)) / 864e5) : null,
    emails: sent.slice(-6).map(e => {
      const d = (e.at || '').slice(0, 10);
      const after = dons.filter(i => (i.date || '') >= d);
      return { at: e.at, route: e.route || null, subject: cleanText(e.subject, 120), donatedAfter: { count: after.length, amount: ils(after.reduce((s, i) => s + (+i.amt || 0), 0)) } };
    }),
    recentDecisions: entries.slice(-6).map(e => ({ at: e.at, route: e.route || null, status: e.status, why: cleanText(e.why, 300) })),
    noteFromLastRun: lastPlan ? { at: lastPlan.at, plan: cleanText(lastPlan.plan, 300) } : null,
  };
}

/**
 * Safety guardrails the USER set. The agent cannot override them; record.mjs check-send enforces them again
 * right before sending. They say only whether sending is ALLOWED now, never what to do.
 */
export function guardrails(docs, now = new Date(), account = {}) {
  const s = settingsView(docs, account), h = historyView(docs, now);
  const blocks = [];
  if (!s.emailAuto) blocks.push({ rule: 'emailAuto-off', why: 'השליחה האוטומטית כבויה בהגדרות' });
  if (s.remindFreq === 'never') blocks.push({ rule: 'freq-never', why: 'תדירות התזכורות היא "אף פעם"' });
  else if (h.daysSinceLastEmail != null && h.daysSinceLastEmail < s.maxOnceInDays) blocks.push({ rule: 'too-soon', why: `מייל נשלח לפני ${h.daysSinceLastEmail} ימים, והמשתמשת הרשתה לכל היותר פעם ב־${s.maxOnceInDays} ימים` });
  if (s.quietShabbat && isShabbat(now)) blocks.push({ rule: 'shabbat', why: 'שבת, והמשתמשת ביקשה שקט בשבת' });
  if (!s.to) blocks.push({ rule: 'no-address', why: 'אין כתובת מייל תקינה בהגדרות' });
  return { maySendNow: blocks.length === 0, blocks, to: s.to };
}
