// Pure functions: turn the user's Firestore documents into facts for the agent.
// Same math as public/index.html (calc, donSum). No network here, so it can be tested offline.

export const TZ = 'Asia/Jerusalem';
export const FREQ_DAYS = { week: 7, '2weeks': 14, month: 30 };

// Date parts in Israel time.
export function ilParts(d) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false });
  const p = Object.fromEntries(f.formatToParts(d).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, min: +p.minute, wd: p.weekday };
}

// Quiet time, approximate: from 15:00 on the eve until 21:00 on the day itself, Israel time.
// Days of rest: Shabbat and the holidays in Israel (Rosh Hashana, Yom Kippur, Sukkot, Simchat Torah, Pesach first and last, Shavuot).
const HOLY = { Tishri: [1, 2, 10, 15, 22], Nisan: [15, 21], Sivan: [6] };
const HEB = new Intl.DateTimeFormat('en-u-ca-hebrew', { timeZone: 'UTC', day: 'numeric', month: 'long' });
function isHolyDay(utcDay) { // days since 1970, a calendar date in Israel
  const d = new Date(utcDay * 864e5 + 432e5);
  if (d.getUTCDay() === 6) return true;
  const p = Object.fromEntries(HEB.formatToParts(d).map(x => [x.type, x.value]));
  return (HOLY[p.month] || []).includes(+p.day);
}
export function isShabbat(d) {
  const p = ilParts(d), n = dayNum(p);
  return (isHolyDay(n) && (p.h < 21 || isHolyDay(n + 1))) || (isHolyDay(n + 1) && p.h >= 15);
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
const DEF = { maaserPct: 10, remindFreq: '2weeks', alertPct: 90, quietShabbat: true, sendHour: '09:00', emailAuto: false, emailTo: '' };
const settingsOf = docs => ({ ...DEF, ...(docs.settings || {}) });

/**
 * What she chose to get mail about (settings.mail). Missing parts come from the older settings:
 * remindFreq for the ma'aser reminder and alertPct for the living fund. New topics start off.
 */
export function mailPrefs(settings) {
  const st = { ...DEF, ...settings }, m = st.mail || {}, f = st.remindFreq;
  const def = {
    maaser: { on: f !== 'never', freq: f === 'never' ? '2weeks' : f, steps: [100], end: true },
    living: { on: false, steps: [+st.alertPct || 90] },
    month: { on: false, steps: [100] },
    goals: { on: false },
    report: { on: false, every: 'month' },
  };
  return Object.fromEntries(Object.keys(def).map(k => [k, { ...def[k], ...(m[k] || {}) }]));
}

const dayNum = (t) => Date.UTC(t.y, t.m - 1, t.d) / 864e5;

// Each function below is one "tool" the agent can call (agent/tools.mjs). None of them decides anything:
// they only return data. Only guardrails() can block a send, and only for safety reasons the user set.

/**
 * Does the agent prepare things for her ON THE SITE (a plan for the month, a reminder)? No approval is needed, and it has
 * nothing to do with mails (emailAuto). Always for the owner. Another user's data is read only once she has opened the agent
 * page, which says that the agent goes over it (settings.agentSeen), or if she turned on mails. agent: false = she stopped it.
 */
export const agentOn = (st, owner = true) => (st || {}).agent !== false && (owner || (st || {}).emailAuto === true || !!(st || {}).agentSeen);
/** The users of one run, the owner first and then whoever turned on mails. */
export const pickUsers = (users, max = 25) => users.filter(u => u.mails || u.site).sort((a, b) => b.owner - a.owner || b.mails - a.mails).slice(0, max);
/** Why the agent may not leave anything on the site now. Mails have their own rules, in guardrails(). */
export function siteBlocks(docs, now = new Date(), account = {}) {
  const s = settingsView(docs, account), blocks = [];
  if (!s.agent) blocks.push({ rule: 'agent-off', why: 'היא הפסיקה את ההצעות באתר, או שעוד לא נכנסה למסך הסוכן' });
  if (s.quietShabbat && isShabbat(now)) blocks.push({ rule: 'shabbat', why: 'שבת או חג, והמשתמשת ביקשה שקט' });
  return blocks;
}

/** The user's reminder settings (what she allowed the agent to do). */
export function settingsView(docs, account = {}) {
  const st = settingsOf(docs);
  // Another user (not the owner): only her own sign-in address, which the Firestore rules let the site
  // store as accountEmail only when Google verified it. A typed address (emailTo) is ignored for her.
  const to = String((account.owner === false ? st.accountEmail : st.emailTo || account.email || st.accountEmail) || '').trim();
  return {
    agent: agentOn(st, account.owner !== false), emailAuto: st.emailAuto === true, emailOnAt: st.emailOnAt || null, emailOffAt: st.emailOffAt || null,
    mail: mailPrefs(st),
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

const isMaaser = e => !e.topic || e.topic === 'maaser'; // entries from before the topics are all ma'aser

/** What the agent did before (its memory): past decisions, its own notes for later, and whether she donated after each email. */
export function historyView(docs, now = new Date()) {
  const entries = ((docs.log && docs.log.entries) || []).slice().sort((a, b) => (a.at || '').localeCompare(b.at || ''));
  const dons = donationsOf(docs);
  const sent = entries.filter(e => e.status === 'sent' && isMaaser(e)); // only ma'aser mails: the other topics have fixed rules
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
    reminder: (docs.log && docs.log.cal) || null, // the last reminder the agent set on the site
    readOnSite: Object.entries((docs.settings?.mail || {}).seen || {}).map(([key, v]) => ({ key: cleanText(key, 60), at: v?.at || null })).sort((a, b) => (a.at || '').localeCompare(b.at || '')).slice(-6),
    recentDecisions: entries.slice(-6).map(e => ({ at: e.at, action: e.action || (e.status === 'sent' ? 'mail' : 'wait'), topic: e.topic || null, route: e.route || null, status: e.status, why: cleanText(e.why, 300) })),
    noteFromLastRun: lastPlan ? { at: lastPlan.at, plan: cleanText(lastPlan.plan, 300) } : null,
  };
}

/** One month's sums: the same calculation as calc() on the site. */
export function monthCalc(docs, key) {
  const st = settingsOf(docs), has = !!(docs.months || {})[key], m = month((docs.months || {})[key]);
  const sum = f => m.items.filter(f).reduce((t, i) => t + (+i.amt || 0), 0);
  const inc = (+m.income || 0) + sum(i => i.kind === 'extra');
  const exL = m.items.filter(i => i.kind === 'extra' && i.split).reduce((t, i) => t + (+i.amt || 0) * (+i.split.living || 0) / 100, 0);
  const rent = m.rent != null ? +m.rent : +st.rent || 0, maaser = monthMaaser(m, st);
  const living = sum(i => i.kind === 'living'), vari = sum(i => i.kind === 'variable'), livAll = (+m.livIn || 0) + exL;
  const exp = rent + maaser + livAll + vari;
  return { has: has && (inc > 0 || exp > 0), inc, rent, maaser, living, livAll, vari, exp, save: inc - exp };
}

/** Savings goals, filled in order from all the savings, as on the site. */
export function goalsState(docs) {
  const st = settingsOf(docs);
  let pool = 0;
  for (const k of Object.keys(docs.months || {})) { const c = monthCalc(docs, k); if (c.has) pool += c.save; }
  pool = Math.max(0, pool);
  return (st.goals || []).map(g => {
    const target = +g.target || 0, have = g.paid ? target : Math.min(pool, target);
    pool -= Math.min(pool, target);
    return { id: g.id, name: cleanText(g.name) || 'היעד שלך', target, have, paid: !!g.paid, reached: !g.paid && target > 0 && have >= target };
  });
}

const HM = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const nis = n => '₪' + Math.round(n).toLocaleString('en-US');
const p2 = n => String(n).padStart(2, '0');

// The highest chosen percent that was passed, unless it (or a higher one) was already handled.
export function stepDue(steps, pct, handled) {
  const h = Math.max(0, ...(steps || []).filter(s => s <= pct + 1e-9));
  return h && !handled.some(s => s >= h) ? h : null;
}

export const DRAFT_DAYS = 7;
/**
 * The draft the agent left for her (agent-log.draft), if it still counts. It lapses after a week, when a ma'aser mail
 * went out or was refused after it, and when the amount left changed, because then its words may be wrong.
 */
function draftState(docs, left, last, now) {
  const d = (docs.log || {}).draft;
  if (!d || d.key !== 'maaser:remind' || !(d.at > (last || '')) || now - new Date(d.at) >= DRAFT_DAYS * 864e5 || Math.abs((+d.left || 0) - left) >= 1) return null;
  return { ...d, approved: String((((docs.settings || {}).mail || {}).ok || {})[d.key] || '') > d.at };
}

/** Notifications she already read on the site (settings.mail.seen). No mail goes out for them, unless she asked for both. */
function seenOf(st) {
  return st.mailUnread === false ? {} : Object.fromEntries(Object.entries((st.mail || {}).seen || {}).map(([k, v]) => [k, (v && v.at) || '']));
}

/**
 * The mails her settings call for right now, at most one per topic. Nothing here is a judgment call, except
 * 'maaser:remind': there the agent decides whether today is a good day (optional: true).
 * key marks a mail as done, so it goes out once: agent-log.sent[key], settings.mail.seen[key] (read on the site), or settings.mail.hold[key] ("don't send" on the site).
 */
export function mailsView(docs, now = new Date()) {
  const st = settingsOf(docs), P = mailPrefs(st), t = ilParts(now), ym = `${t.y}-${p2(t.m)}`, today = dayNum(t);
  const log = docs.log || {}, sent = log.sent || {}, hold = { ...seenOf(st), ...((st.mail || {}).hold || {}) };
  const done = { ...hold, ...sent };
  const handled = prefix => Object.keys(done).filter(k => k.startsWith(prefix)).map(k => +k.slice(prefix.length)).filter(n => n > 0);
  const old = (log.entries || []).filter(e => e.status === 'sent' && isMaaser(e) && !e.key); // before keys existed
  const out = [], waiting = [];
  const add = (key, topic, route, card, extra = {}) => out.push({ key, topic, route, optional: false, ...card, ...extra });

  if (P.maaser.on) {
    const m = maaserView(docs, now), full = m.left < 0.5, pct = m.owed ? (full ? 100 : m.given / m.owed * 100) : 0;
    const base = `maaser:${m.year}:`, skip = P.maaser.skip && P.maaser.skip.y === m.year ? P.maaser.skip.s || [] : [];
    const thisYear = e => (e.at || '').startsWith(String(m.year));
    const was = [...handled(base), ...skip, ...(old.some(e => e.route === 'thanks' && thisYear(e)) ? [100] : [])];
    const step = m.owed ? stepDue(P.maaser.steps, pct, was) : null;
    const card = { kicker: `מעשר ${m.year}`, hero: nis(m.left), caption: `נשאר לתרום · ${m.daysToPeriodEnd} ימים לסוף השנה`, share: m.owed ? m.given / m.owed : 0, cta: ['לרשום תרומה', '#donate'],
      facts: { owed: ils(m.owed), given: ils(m.given), left: ils(m.left), pct: Math.floor(pct), daysToPeriodEnd: m.daysToPeriodEnd } };
    const last = [...[...Object.entries(hold), ...Object.entries(sent)].filter(([k]) => k.startsWith('maaser:')).map(([, at]) => at), ...old.map(e => e.at)].filter(Boolean).sort().pop();
    const since = last ? today - dayNum(ilParts(new Date(last))) : null, every = FREQ_DAYS[P.maaser.freq] || (P.maaser.freq === 'never' ? null : 14);
    if (step === 100) add(base + 100, 'maaser', 'thanks', { ...card, hero: nis(m.owed), caption: `כל המעשר של ${m.year} נתרם`, share: 1, cta: ['לראות את התרומות', '#donate'], because: 'כי בחרת מייל כשכל המעשר נתרם', subject: `כל המעשר של ${m.year} נתרם. תודה!`, text: ['סיימת את כל המעשר של השנה. כל הכבוד!'] });
    else if (P.maaser.end && !full && m.daysToPeriodEnd <= 14 && !done[base + 'end'] && !old.some(e => e.route === 'end' && thisYear(e)))
      add(base + 'end', 'maaser', 'end', { ...card, because: 'כי בחרת תזכורת לפני סוף השנה', subject: `${m.daysToPeriodEnd} ימים לסוף השנה: נשארו ${nis(m.left)} מהמעשר`, text: [`השנה הפרשת ${nis(m.owed)} למעשר, וכבר תרמת ${nis(m.given)}.`, `נשארו ${nis(m.left)} לתרום עד סוף השנה.`] });
    else if (step) add(base + step, 'maaser', 'milestone', { ...card, because: `כי בחרת מייל כשתרמת ${step}% מהמעשר`, subject: `כבר תרמת ${Math.floor(pct)}% מהמעשר של ${m.year}`, text: [`השנה הפרשת ${nis(m.owed)} למעשר, וכבר תרמת ${nis(m.given)}. יפה מאוד!`] });
    else if (every && !full && m.owed) {
      if (since != null && since < every) waiting.push({ rule: 'too-soon', why: `מייל על המעשר נשלח לפני ${since} ימים, והמשתמשת בחרה תזכורת לכל היותר פעם ב־${every} ימים` });
      else {
        // A draft waits for her answer on the site. Approved: it must go out, in exactly the words she saw.
        const d = draftState(docs, m.left, last, now);
        const extra = d ? { optional: !d.approved, draft: d.approved ? 'approved' : 'pending', words: { subject: d.subject, paragraphs: d.paragraphs } } : { optional: true };
        add('maaser:remind', 'maaser', 'gentle', { ...card, because: 'כי בחרת תזכורת קבועה על המעשר', subject: `נשארו ${nis(m.left)} מהמעשר של ${m.year}`, text: [`השנה הפרשת ${nis(m.owed)} למעשר, וכבר תרמת ${nis(m.given)}.`] }, extra);
      }
    }
  }
  const c = monthCalc(docs, ym), mn = HM[t.m - 1], daysLeft = new Date(Date.UTC(t.y, t.m, 0)).getUTCDate() - t.d;
  if (P.living.on && c.livAll > 0) {
    const pct = c.living / c.livAll * 100, left = c.livAll - c.living, step = stepDue(P.living.steps, pct, handled(`living:${ym}:`)), p = Math.floor(pct);
    if (step) add(`living:${ym}:${step}`, 'living', 'alert', { kicker: `קופת המחיה · ${mn}`, hero: nis(Math.abs(left)), caption: left < 0 ? `מעבר לקופה של ${mn} (${nis(c.livAll)})` : `נשארו מתוך ${nis(c.livAll)} של ${mn}`, share: pct / 100, warn: pct >= 90, cta: ['לקופת המחיה', '#wallet'], because: `כי בחרת מייל ב־${step}% מהקופה`,
      subject: left > 0 ? `נשארו ${nis(left)} בקופת המחיה` : left === 0 ? 'הקופה של החודש נגמרה' : `יצאו ${nis(-left)} מעבר לקופה של החודש`,
      text: [`יצאו ${p}% מהקופה של החודש${left > 0 && daysLeft > 0 ? `, ונשארו ${daysLeft} ימים. זה בערך ${nis(left / daysLeft)} ליום` : ''}.`], facts: { budget: ils(c.livAll), spent: ils(c.living), left: ils(left), pct: p, daysLeft } });
  }
  if (P.month.on && c.inc > 0) {
    const pct = c.exp / c.inc * 100, step = stepDue(P.month.steps, pct, handled(`month:${ym}:`)), p = Math.floor(pct);
    if (step) add(`month:${ym}:${step}`, 'month', 'alert', { kicker: `הוצאות מול הכנסה · ${mn}`, hero: nis(c.exp), caption: `יצאו מתוך ${nis(c.inc)} שנכנסו ב${mn}`, share: pct / 100, warn: pct >= 100, cta: ['למסך החודש', '#month'], because: `כי בחרת מייל ב־${step}% מההכנסה`,
      subject: c.exp > c.inc ? `ב${mn} יצא יותר ממה שנכנס` : `יצאו ${p}% ממה שנכנס ב${mn}`, text: ['זה כולל שכר דירה, מעשר, קופת המחיה והוצאות משתנות.'], facts: { income: ils(c.inc), out: ils(c.exp), pct: p } });
  }
  if (P.goals.on) {
    const g = goalsState(docs).find(g => g.reached && !done['goal:' + g.id] && !(P.goals.skip || []).includes(g.id));
    if (g) add('goal:' + g.id, 'goals', 'goal', { kicker: 'יעדי חיסכון', hero: nis(g.target), caption: `נחסכו ל${g.name}`, share: 1, cta: ['ליעדי החיסכון', '#goals'], because: 'כי ביקשת מייל כשמגיעים ליעד', subject: `הגעת ליעד: ${g.name}`, text: ['כל הכבוד! חסכת את כל הסכום.'], facts: { goal_untrusted: g.name, target: ils(g.target) } });
  }
  if (P.report.on) {
    const wk = P.report.every === 'week', wd = new Date(today * 864e5).getUTCDay();
    const prev = t.m === 1 ? `${t.y - 1}-12` : `${t.y}-${p2(t.m - 1)}`;
    const key = wk ? 'report:w:' + new Date((today - wd) * 864e5).toISOString().slice(0, 10) : 'report:' + prev;
    const r = monthCalc(docs, wk ? ym : prev), name = wk ? mn : HM[+prev.slice(5) - 1];
    if ((wk ? wd <= 2 : t.d <= 7) && r.has && !done[key]) add(key, 'report', 'report', { kicker: wk ? 'סיכום שבועי' : 'סיכום חודשי', hero: (r.save < 0 ? '-' : '') + nis(Math.abs(r.save)), caption: r.save < 0 ? `יצא יותר ממה שנכנס ב${name}` : wk ? `נשאר לחיסכון ב${name}, עד עכשיו` : `נשאר לחיסכון ב${name}`,
      rows: [['נכנס', nis(r.inc)], ['שכר דירה וקבועות', nis(r.rent)], ['מעשר', nis(r.maaser)], ['קופת המחיה', nis(r.livAll)], ['הוצאות משתנות', nis(r.vari)]], cta: ['למסך החודש', '#month'], because: wk ? 'כי בחרת סיכום שבועי' : 'כי בחרת סיכום חודשי',
      subject: wk ? `${name} עד עכשיו` : `הסיכום של ${name}`, text: [wk ? 'ככה נראה החודש עד עכשיו.' : `ככה נראה ${name}.`], facts: { income: ils(r.inc), out: ils(r.exp), saved: ils(r.save) } });
  }
  for (const m of out) { const l = laterOf(docs, now, m); if (l) m.later = l; }
  return { mails: out, waiting };
}

/** The hour she chose. The run starts 8 minutes before it. laterToday: her hour is still ahead today. */
export function scheduleView(docs, now = new Date()) {
  const m = /^(\d{2}):00$/.exec(settingsOf(docs).sendHour || ''), h = m && +m[1] >= 1 && +m[1] <= 23 ? +m[1] : 9, t = ilParts(now);
  return { sendHour: p2(h) + ':00', cron: `CRON_TZ=${TZ} 52 ${h - 1} * * *`, laterToday: t.h * 60 + t.min < h * 60 - 20 };
}

/**
 * Safety guardrails the USER set. The agent cannot override them; record.mjs check-send enforces them again
 * right before sending. With a key: may this exact mail be sent now?
 */
// Users other than the owner get at most this many mails a day, whatever topics they chose.
export const DAILY_CAP = 3;
function sentToday(docs, now) {
  const t = ilParts(now), day = d => { const x = ilParts(new Date(d)); return x.y === t.y && x.m === t.m && x.d === t.d; };
  return ((docs.log && docs.log.entries) || []).filter(e => e.status === 'sent' && e.at && day(e.at)).length;
}

export function guardrails(docs, now = new Date(), account = {}, key = null) {
  const s = settingsView(docs, account), v = mailsView(docs, now);
  const blocks = [];
  if (!s.emailAuto) blocks.push({ rule: 'emailAuto-off', why: 'השליחה האוטומטית כבויה בהגדרות' });
  if (s.quietShabbat && isShabbat(now)) blocks.push({ rule: 'shabbat', why: 'שבת או חג, והמשתמשת ביקשה שקט' });
  if (!s.to) blocks.push({ rule: 'no-address', why: 'אין כתובת מייל תקינה בהגדרות' });
  if (account.owner === false && sentToday(docs, now) >= DAILY_CAP) blocks.push({ rule: 'daily-cap', why: `כבר נשלחו היום ${DAILY_CAP} מיילים, המקסימום ליום` });
  if (key && v.mails.some(m => m.key === key && m.draft === 'pending')) blocks.push({ rule: 'awaiting-approval', why: 'הטיוטה מחכה לאישור שלה באתר' });
  if (key && !v.mails.some(m => m.key === key)) blocks.push({ rule: 'not-due', why: 'המייל הזה כבר נשלח, או שההגדרות שלה לא מבקשות אותו עכשיו' });
  return { maySendNow: blocks.length === 0 && v.mails.some(m => m.draft !== 'pending'), blocks, waiting: v.waiting, to: s.to, mails: v.mails.map(m => ({ key: m.key, optional: m.optional, ...(m.draft ? { draft: m.draft } : {}) })) };
}

const parseDay = s => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''), n = m && Date.UTC(+m[1], m[2] - 1, +m[3]) / 864e5; return m && dayStr(n) === s ? n : null; };
const dayStr = n => new Date(n * 864e5).toISOString().slice(0, 10);

/**
 * The reminder the agent set (agent-log.cal): shown on the site until its date, with a link that adds it to her own
 * calendar. Works for every user, because nothing is connected to anyone's calendar. She can hide it (hold['cal:DATE']).
 */
export function reminderOf(docs, now, left) {
  const c = (docs.log || {}).cal, hold = (((docs.settings || {}).mail || {}).hold || {});
  return c && parseDay(c.date) && c.date >= dayStr(dayNum(ilParts(now))) && left >= 0.5 && !hold['cal:' + c.date] ? c : null;
}

/** A Google Calendar link with the event filled in. Nothing is added until she presses Save there. */
export function calendarLink(date, hour, text = LATER.maaser[0], page = LATER.maaser[1]) {
  const d = date.replace(/-/g, ''), h = p2(+String(hour).slice(0, 2));
  return 'https://calendar.google.com/calendar/render?' + new URLSearchParams({ action: 'TEMPLATE', text, dates: `${d}T${h}0000/${d}T${h}1500`, ctz: TZ, details: 'https://budget-ad361.web.app/#' + page });
}

// "Add to calendar" in a mail or a notification: what the event says and which page it opens. Same as LATER on the site.
export const LATER = { maaser: ['לתרום את יתרת המעשר', 'donate'], living: ['לעבור על קופת המחיה', 'wallet'], month: ['לעבור על ההוצאות של החודש', 'month'], report: ['לעבור על הסיכום', 'month'] };
/** The link for one mail: the date the agent's reminder is set for, or else tomorrow (after Shabbat or a holiday if she wants quiet). */
function laterOf(docs, now, mail) {
  if (mail.route === 'thanks' || !LATER[mail.topic]) return null; // good news only: nothing to do later
  const st = settingsOf(docs), hour = scheduleView(docs, now).sendHour, t = ilParts(now);
  const rem = mail.topic === 'maaser' && reminderOf(docs, now, maaserView(docs, now).left);
  let n = dayNum(t) + 1;
  if (st.quietShabbat !== false) while (isHolyDay(n) || (isHolyDay(n + 1) && +hour.slice(0, 2) >= 15)) n++;
  const date = rem ? rem.date : dayStr(n);
  if (mail.topic === 'maaser' && date > `${t.y}-12-31`) return null; // too late for this year's ma'aser
  return { date, link: calendarLink(date, hour, ...LATER[mail.topic]) };
}

/** May the agent set one ma'aser reminder for this date (YYYY-MM-DD)? Without a date: in general. */
export const CAL_AHEAD = 14, CAL_GAP = 7;
export function reminderView(docs, now = new Date(), account = {}, date = null) {
  const s = settingsView(docs, account), m = maaserView(docs, now), today = dayNum(ilParts(now)), cal = (docs.log || {}).cal;
  const maxDay = Math.min(today + CAL_AHEAD, today + m.daysToPeriodEnd), h = +scheduleView(docs, now).sendHour.slice(0, 2);
  const blocks = siteBlocks(docs, now, account), stop = (rule, why) => blocks.push({ rule, why });
  if (!s.mail.maaser.on || s.mail.maaser.freq === 'never') stop('topic-off', 'היא לא רוצה תזכורות קבועות על המעשר');
  if (m.left < 0.5) stop('nothing-left', 'אין מעשר שנשאר לתרום');
  if (maxDay <= today) stop('period-over', 'היום הוא היום האחרון של השנה');
  if (cal && (cal.date >= dayStr(today) || today - dayNum(ilParts(new Date(cal.at))) < CAL_GAP)) stop('has-reminder', `כבר יש תזכורת ל־${cal.date}, או שנקבעה אחת בשבוע האחרון`);
  const held = Object.entries((docs.settings?.mail || {}).hold || {}).filter(([k]) => k.startsWith('maaser:')).map(([, at]) => at).sort().pop();
  if (held && today - dayNum(ilParts(new Date(held))) < CAL_GAP) stop('held', 'היא ביקשה השבוע לא לשלוח תזכורת מעשר');
  if (date != null) {
    const n = parseDay(date);
    if (n == null || n <= today || n > maxDay) stop('bad-date', `התאריך צריך להיות בין ${dayStr(today + 1)} ל־${dayStr(maxDay)}`);
    else if (s.quietShabbat && (isHolyDay(n) || (isHolyDay(n + 1) && h >= 15))) stop('quiet-date', 'התאריך יוצא בשבת או בחג');
  }
  return { allowed: blocks.length === 0, blocks, from: dayStr(today + 1), to: dayStr(maxDay) };
}

/** What the agent may do right now. Every mail in `send` stands on its own: several can go out on the same day. */
export function actionsView(docs, now = new Date(), account = {}) {
  const v = mailsView(docs, now), g = guardrails(docs, now, account), remind = v.mails.find(m => m.key === 'maaser:remind');
  const open = v.mails.filter(m => m.draft !== 'pending').map(m => m.key);
  const draftWhy = g.blocks.length ? g.blocks[0].why : !remind ? 'תזכורת המעשר לא מחכה עכשיו' : remind.draft ? 'כבר יש טיוטה: ' + (remind.draft === 'approved' ? 'היא אושרה, אז שולחים אותה' : 'היא מחכה לתשובה') : null;
  const { allowed, blocks, from, to } = reminderView(docs, now, account);
  return {
    send: { must: g.blocks.length ? [] : open.filter(k => !v.mails.find(m => m.key === k).optional), youDecide: g.blocks.length ? [] : open.filter(k => v.mails.find(m => m.key === k).optional), blocks: g.blocks, waiting: v.waiting },
    draft: { allowed: !draftWhy, ...(draftWhy ? { why: draftWhy } : { key: 'maaser:remind' }) },
    reminder: { allowed, from, to, why: blocks.map(b => b.why) },
    plan: (({ todo, month, why }, b) => ({ allowed: todo && !b.length, month, why: b.length ? b[0].why : why }))(planView(docs, now), siteBlocks(docs, now, account)),
    nextCheck: nextRange(docs, now),
  };
}

export const NEXT_MAX = 7;
function nextRange(docs, now) {
  const today = dayNum(ilParts(now)), m = maaserView(docs, now);
  const cap = m.left >= 0.5 && m.daysToPeriodEnd > 0 ? Math.min(NEXT_MAX, m.daysToPeriodEnd) : NEXT_MAX;
  return { from: dayStr(today + 1), to: dayStr(today + cap) };
}
/** Is this a date the agent may choose for its next check? */
export function nextOk(docs, now, date) { const r = nextRange(docs, now), n = parseDay(date); return n != null && date >= r.from && date <= r.to; }

/** What the agent's decision rested on. When it changes, the agent checks again without waiting for the date it chose. */
export function stateKey(docs, now = new Date()) {
  const st = settingsOf(docs), p = mailPrefs(st).maaser;
  return JSON.stringify([p.on, p.freq, p.steps, p.end, st.emailOnAt || null, ils(maaserView(docs, now).left)]);
}

/**
 * Does she need a full check today? The daily run asks this first. The date the agent chose (agent-log.next) only
 * postpones its own decision: a mail she asked for, or a draft she approved, is never held back by it.
 */
export function dueView(docs, now = new Date(), account = {}) {
  const next = (docs.log || {}).next || null, today = dayStr(dayNum(ilParts(now))), plan = next && { date: next.date, why: next.why || '' };
  const yes = why => ({ check: true, why, plan });
  const mails = settingsOf(docs).emailAuto === true, pl = siteBlocks(docs, now, account).length ? { todo: false } : planView(docs, now);
  if (!mails && !pl.todo && !reminderView(docs, now, account).allowed) return { check: false, why: 'המיילים כבויים, ואין עכשיו מה להכין באתר', plan };
  if (!next || !parseDay(next.date)) return yes('עוד לא נקבע מועד לבדיקה');
  if (next.date <= today) return yes('הגיע המועד שנקבע');
  if (mails && mailsView(docs, now).mails.some(m => !m.optional)) return yes('מחכה מייל שהיא ביקשה או אישרה');
  if (pl.todo) return yes(pl.why);
  if (next.state !== stateKey(docs, now)) return yes('המעשר או ההגדרות השתנו מאז הבדיקה הקודמת');
  return { check: false, why: `הבדיקה הבאה נקבעה ל־${next.date}`, plan };
}

// ---------- preparing the next month ----------
export const PLAN_DAYS = 7; // the last week of a month (for the next one) and the first week (for this one)
const monthName = k => HM[+k.slice(5) - 1];

/**
 * Everything the agent needs to prepare a month from what really happened: up to 6 past months, her goals, what became
 * of earlier plans, and what she wrote ("something changed"). Facts only: what they mean and what to propose is the agent's call.
 */
export function planView(docs, now = new Date()) {
  const st = settingsOf(docs), t = ilParts(now), ym = `${t.y}-${p2(t.m)}`, last = new Date(Date.UTC(t.y, t.m, 0)).getUTCDate();
  const nextM = t.m === 12 ? `${t.y + 1}-01` : `${t.y}-${p2(t.m + 1)}`, plan = (docs.log || {}).plan || null, n = st.planNote;
  const noteOpen = !!(n && n.at && /^\d{4}-\d{2}$/.test(n.month || '') && n.month >= ym && n.month <= nextM && !(plan && plan.month === n.month && plan.at >= n.at));
  const target = noteOpen ? n.month : t.d > last - PLAN_DAYS ? nextM : t.d <= PLAN_DAYS ? ym : null;
  const keys = Object.keys(docs.months || {}).filter(k => k <= ym && k !== target && monthCalc(docs, k).inc > 0).sort().slice(-6);
  const months = keys.map(k => {
    const c = monthCalc(docs, k), items = month(docs.months[k]).items, days = items.map(i => i.date || '').filter(d => d.startsWith(k)).sort();
    let sum = 0, out = null;
    for (const i of items.filter(i => i.kind === 'living').sort((a, b) => (a.date || '').localeCompare(b.date || ''))) { sum += +i.amt || 0; if (!out && c.livAll > 0 && sum > c.livAll) out = +(i.date || '').slice(8) || null; }
    return { month: k, income: ils(c.inc), oneTimeIncome: ils(c.inc - (+month(docs.months[k]).income || 0)), rent: ils(c.rent), livingIn: ils(c.livAll), livingSpent: ils(c.living), livingRanOutOnDay: out,
      variable: ils(c.vari), saved: ils(c.save), firstEntry: days[0] || null, ...(k === ym && t.d <= last - PLAN_DAYS ? { stillRunning: true } : {}), ...(docs.months[k].imported ? { importedWithoutDetails: true } : {}) };
  });
  const full = months.filter(m => !m.stillRunning && !m.importedWithoutDetails), avg = f => full.length ? ils(full.reduce((s, m) => s + m[f], 0) / full.length) : null;
  const mine = plan && plan.month === target ? plan : null, okd = (st.plans || {})[target] || {};
  const has = months.length > 0, todo = !!target && has && (noteOpen || !mine);
  const text = n ? cleanText(n.text, 300) : '';
  return {
    todo, month: target,
    why: !target ? 'לא שבוע אחרון ולא שבוע ראשון של חודש' : !has ? 'אין עדיין אף חודש עם הכנסה' : noteOpen ? 'היא כתבה שמשהו השתנה' : mine ? 'כבר יש הצעה לחודש הזה' : `צריך להכין את ${monthName(target)}`,
    fixed: { rent: ils(+st.rent || 0), maaserPct: +st.maaserPct || 0 },
    months, average: { fullMonths: full.length, income: avg('income'), livingSpent: avg('livingSpent'), variable: avg('variable'), saved: avg('saved') },
    lowestIncome: full.length ? Math.min(...full.map(m => m.income)) : null, highestIncome: full.length ? Math.max(...full.map(m => m.income)) : null,
    goals: goalsState(docs).filter(g => !g.paid && !g.reached).slice(0, 3).map(g => ({ name_untrusted: g.name, target: ils(g.target), have: ils(g.have), missing: ils(g.target - g.have) })),
    ...(noteOpen ? { note: { at: n.at, text_untrusted: text, ...(String(n.text || '').trim() && !text ? { removedSuspiciousText: true } : {}) } } : {}),
    currentPlan: mine ? { at: mine.at, income: mine.income, living: mine.living, save: mine.save, answer: okd.ok === mine.at ? 'approved' : okd.no === mine.at ? 'declined' : 'waiting' } : null,
    earlierPlans: Object.entries(st.plans || {}).filter(([k, v]) => k < (target || ym) && v).sort().slice(-3).map(([k, v]) => ({ month: k, approved: !!v.ok, planned: v.ok ? { income: ils(+v.income || 0), living: ils(+v.living || 0), save: ils(+v.save || 0) } : null, actual: (c => ({ income: ils(c.inc), living: ils(c.living), saved: ils(c.save) }))(monthCalc(docs, k)) })),
  };
}

const TOPICS = ['living', 'goals', 'income', 'variable', 'month', 'data'];
/**
 * Checks a plan the agent wrote, and returns it ready to save. Rent and ma'aser are not the agent's to choose: they come
 * from her settings. The plan changes nothing by itself: the site applies it only after she approves.
 */
export function makePlan(docs, now, p) {
  const v = planView(docs, now), err = m => { throw new Error('plan not allowed: ' + m); };
  if (!v.todo) err(v.why);
  if (!p || p.month !== v.month) err('month must be ' + v.month);
  const num = k => { const n = p[k]; if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) err(k + ' must be a number, 0 or more'); return Math.round(n); };
  const income = num('income'), living = num('living'), save = num('save');
  const top = Math.max(...v.months.map(m => m.income));
  if (!income || income > top * 2) err(`income must be between 1 and ${top * 2}`);
  const left = Math.round(income - v.fixed.rent - income * v.fixed.maaserPct / 100 - living - save);
  if (save > 0 && left < 0) err(`save is more than what is left (${left + save})`);
  if ('maaser' in p || 'rent' in p) err('rent and maaser come from her settings');
  const findings = (Array.isArray(p.findings) ? p.findings : []).slice(0, 4).map(f => ({ topic: TOPICS.includes(f.topic) ? f.topic : err('finding topic must be one of ' + TOPICS), title: cleanText(f.title, 90), detail: cleanText(f.detail, 220), suggest: cleanText(f.suggest, 140) }));
  if (!findings.length || findings.some(f => !f.title)) err('needs 1 to 4 findings, each with a title');
  if (findings.some(f => f.topic === 'variable' && f.suggest)) err('variable spending is only summed up, never with a suggestion');
  const say = cleanText(p.say, 300);
  if (v.note && !say) err('she wrote that something changed: say what you changed because of it');
  if ([say, ...findings.flatMap(f => [f.title, f.detail, f.suggest])].some(x => /מעשר/.test(x))) err("the ma'aser is not part of the plan, so its text must not mention it");
  const full = v.average.fullMonths;
  const c = v.currentPlan;
  return { month: v.month, income, living, save, findings, say, basedOn: v.months.map(m => m.month).slice(-6), fullMonths: full, ...(c ? { was: { income: c.income, living: c.living, save: c.save } } : {}) };
}

/** Numbers in the plan's text that appear nowhere in the data: the agent must check each one before it relies on it. */
export function strayNumbers(docs, now, plan) {
  const v = planView(docs, now), all = s => (String(s).match(/\d[\d,]*/g) || []).map(x => +x.replace(/,/g, ''));
  const known = new Set(all(JSON.stringify([v, plan.income, plan.living, plan.save, plan.was || '']).replace(/,(?=\D|$)/g, ' ').replace(/(\d),(?=\d)/g, '$1 ')));
  return [...new Set([plan.say, ...plan.findings.flatMap(f => [f.title, f.detail, f.suggest])].flatMap(all))].filter(n => n >= 32 && !known.has(n));
}
