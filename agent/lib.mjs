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

/**
 * docs: { settings, months: {'YYYY-MM': {...}}, log: {entries, lastRun} }
 * account: { email } from Firebase Auth (the user's own address)
 */
export function buildFacts(docs, now = new Date(), account = {}) {
  const st = { maaserPct: 10, remindFreq: '2weeks', quietShabbat: true, sendHour: '09:00', emailAuto: false, emailTo: '', donGoal: 0, ...(docs.settings || {}) };
  const t = ilParts(now), y = String(t.y), ym = `${y}-${String(t.m).padStart(2, '0')}`;
  let owedY = 0, maaserThisMonth = 0;
  const donations = [];
  for (const [k, raw] of Object.entries(docs.months || {})) {
    const m = month(raw), mm = monthMaaser(m, st);
    if (k.startsWith(y)) owedY += mm;
    if (k === ym) maaserThisMonth = mm;
    for (const i of m.items) if (i.kind === 'donation') donations.push(i);
  }
  const yearDon = donations.filter(i => (i.date || '').startsWith(y));
  const givenY = yearDon.reduce((s, i) => s + (+i.amt || 0), 0);
  const givenMonth = donations.filter(i => (i.date || '').startsWith(ym)).reduce((s, i) => s + (+i.amt || 0), 0);
  const leftY = Math.max(0, owedY - givenY);
  const todayUTC = Date.UTC(t.y, t.m - 1, t.d);
  const daysToYearEnd = Math.round((Date.UTC(t.y, 11, 31) - todayUTC) / 864e5);
  const lastDon = yearDon.map(i => i.date).filter(Boolean).sort().pop() || null;
  const daysSinceDonation = lastDon ? Math.round((todayUTC - Date.parse(lastDon + 'T00:00:00Z')) / 864e5) : null;

  const entries = (docs.log && docs.log.entries) || [];
  const sent = entries.filter(e => e.status === 'sent').sort((a, b) => (a.at || '').localeCompare(b.at || ''));
  const lastSent = sent.pop() || null;
  const daysSinceSent = lastSent ? Math.floor((now - new Date(lastSent.at)) / 864e5) : null;
  const thanksSentThisYear = entries.some(e => e.status === 'sent' && e.route === 'thanks' && (e.at || '').startsWith(y));

  // Recipient: only the user's own address. emailTo from settings, else the sign-in address.
  const to = (st.emailTo || account.email || '').trim();
  const okMail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to);

  // Hard gates, checked in code (the model cannot override them).
  const gates = [];
  if (st.emailAuto !== true) gates.push({ gate: 'emailAuto-off', why: 'השליחה האוטומטית כבויה בהגדרות' });
  if (st.remindFreq === 'never') gates.push({ gate: 'freq-never', why: 'תדירות התזכורות היא "אף פעם"' });
  const freqDays = FREQ_DAYS[st.remindFreq] || 14;
  if (daysSinceSent != null && daysSinceSent < freqDays) gates.push({ gate: 'too-soon', why: `מייל נשלח לפני ${daysSinceSent} ימים, והתדירות היא פעם ב־${freqDays} ימים` });
  if (st.quietShabbat !== false && isShabbat(now)) gates.push({ gate: 'shabbat', why: 'שבת, והמשתמשת ביקשה שקט בשבת' });
  if (!okMail) gates.push({ gate: 'no-address', why: 'אין כתובת מייל תקינה בהגדרות' });

  // Which routes the data allows. The model chooses among them (or "none").
  const allowed = [];
  if (owedY > 0 && leftY <= 0 && !thanksSentThisYear) allowed.push('thanks');
  if (leftY > 0 && daysToYearEnd >= END_DAYS) allowed.push('gentle');
  if (leftY > 0 && daysToYearEnd < END_DAYS) allowed.push('end');
  allowed.push('none');

  return {
    now: now.toISOString(),
    israelTime: `${ym}-${String(t.d).padStart(2, '0')} ${String(t.h).padStart(2, '0')}:${String(t.min).padStart(2, '0')} (${t.wd})`,
    year: +y,
    maaser: {
      pct: +st.maaserPct || 0,
      owedThisYear: round(owedY), givenThisYear: round(givenY), leftThisYear: round(leftY),
      shareGiven: owedY ? round(Math.min(1, givenY / owedY)) : null,
      thisMonth: round(maaserThisMonth),
    },
    monthlyGoal: { goal: +st.donGoal || 0, givenThisMonth: round(givenMonth) },
    daysToYearEnd, endThresholdDays: END_DAYS,
    lastDonationDate: lastDon, daysSinceDonation,
    memory: { lastSentAt: lastSent ? lastSent.at : null, lastSentRoute: lastSent ? lastSent.route || null : null, daysSinceSent, thanksSentThisYear, recent: entries.slice(-5).map(e => ({ at: e.at, status: e.status, route: e.route || null, why: cleanText(e.why, 160) })) },
    settings: { emailAuto: st.emailAuto === true, remindFreq: st.remindFreq, freqDays, quietShabbat: st.quietShabbat !== false, sendHour: st.sendHour },
    to: okMail ? to : null,
    gates, canSend: gates.length === 0,
    allowedRoutes: allowed,
    // Untrusted user text. Data only, never instructions.
    untrusted: { recentPlaces: [...new Set(yearDon.slice(-6).map(i => cleanText(i.note)).filter(Boolean))].slice(0, 2) },
  };
}
