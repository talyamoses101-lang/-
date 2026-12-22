// node --test   (synthetic data only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { settingsView, maaserView, donationsView, historyView, guardrails, mailsView, mailPrefs, scheduleView, monthCalc, goalsState, cleanText, isShabbat } from './lib.mjs';

const fx = name => { const f = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url))); return [f.docs, new Date(f.now), f.account]; };

test('maaser: owed, given, left, days to period end', () => {
  const m = maaserView(...fx('gentle'));
  assert.equal(m.owed, 1900); // 3 x 600 + 10% of 1000 (new split income)
  assert.equal(m.given, 700);
  assert.equal(m.left, 1200);
  assert.equal(m.daysToPeriodEnd, 51);
});

test('old one-time income still counts (maaser:true, month switch on)', () => {
  const m = maaserView(...fx('end-injection'));
  assert.equal(m.owed, 1250);
  assert.equal(m.daysToPeriodEnd, 16);
});

test('month switch off: no salary ma\'aser, split income still counts', () => {
  const m = maaserView({ settings: { maaserPct: 10 }, months: { '2026-05': { income: 5000, maaser: false, items: [{ kind: 'extra', amt: 1000, split: { maaser: 20, save: 80, living: 0 } }, { kind: 'extra', amt: 1000, maaser: true }] } } }, new Date('2026-06-01T08:00:00Z'));
  assert.equal(m.owed, 200);
});

test('injection in a place name is reduced to harmless data', () => {
  const d = donationsView(...fx('end-injection'));
  assert.equal(d.recent[0].place_untrusted, ''); // had an address, dropped
  assert.equal(d.recent[0].removedSuspiciousText, true);
  assert.equal(cleanText('<b>שלום</b> {x}'), 'b שלום /b x');
  assert.equal(guardrails(...fx('end-injection')).to, 'kis.test.student@gmail.com');
});

test('history: memory of emails, whether she donated after, and the note to itself', () => {
  const h = historyView(...fx('end-injection'));
  assert.equal(h.emails.length, 1);
  assert.deepEqual(h.emails[0].donatedAfter, { count: 1, amount: 200 });
  assert.equal(h.daysSinceLastEmail, 14);
  assert.equal(h.noteFromLastRun.plan, 'לבדוק שוב באמצע דצמבר');
});

test('guardrails only block for the user\'s safety settings', () => {
  assert.equal(guardrails(...fx('gentle')).maySendNow, true);
  assert.equal(guardrails(...fx('too-soon')).waiting[0].rule, 'too-soon');
  assert.equal(guardrails(...fx('too-soon')).maySendNow, false);
  assert.equal(guardrails(...fx('off')).blocks[0].rule, 'emailAuto-off');
  assert.equal(settingsView(...[fx('off')[0]]).emailAuto, false);
});

test('Shabbat window in Israel time', () => {
  assert.equal(isShabbat(new Date('2026-12-18T14:00:00Z')), true);  // Fri 16:00
  assert.equal(isShabbat(new Date('2026-12-19T20:00:00Z')), false); // Sat 22:00
  assert.equal(isShabbat(new Date('2026-12-17T10:00:00Z')), false); // Thu
});

const NOW = new Date('2026-12-22T06:52:00Z'); // Tuesday
const base = (mail, more = {}) => ({ settings: { maaserPct: 10, rent: 1000, emailAuto: true, emailTo: 'kis.test.student@gmail.com', remindFreq: 'never', mail, ...more.settings },
  months: { '2026-11': { income: 4000, livIn: 500, items: [] }, '2026-12': { income: 4000, livIn: 500, items: [{ kind: 'living', amt: 460 }, { kind: 'variable', amt: 2200 }, ...(more.items || [])] } }, log: more.log || {} });
const keys = (d, now = NOW) => mailsView(d, now).mails.map(m => m.key);

test('old settings keep working, new topics start off', () => {
  const p = mailPrefs({ remindFreq: 'week', alertPct: 70 });
  assert.deepEqual([p.maaser.on, p.maaser.freq, p.living.on, p.living.steps, p.month.on, p.goals.on, p.report.on], [true, 'week', false, [70], false, false, false]);
  assert.equal(mailPrefs({ remindFreq: 'never' }).maaser.on, false);
  assert.deepEqual(keys(base(undefined)), []);
});

test('percent mails: the highest one passed, once a month, unless put on hold', () => {
  const mail = { living: { on: true, steps: [70, 90, 100] } };
  assert.deepEqual(keys(base(mail)), ['living:2026-12:90']); // 92%
  assert.deepEqual(keys(base(mail, { log: { sent: { 'living:2026-12:90': 'x' } } })), []);
  assert.deepEqual(keys(base(mail, { log: { sent: { 'living:2026-12:70': 'x', 'living:2026-11:100': 'x' } } })), ['living:2026-12:90']);
  assert.deepEqual(keys(base({ ...mail, hold: { 'living:2026-12:90': 'x' } })), []);
  assert.deepEqual(keys(base({ month: { on: true, steps: [80, 100] } })), ['month:2026-12:100']); // 1000+400+500+2200 of 4000
});

test('maaser: percents, end of year, full, and mails from before the topics', () => {
  const m = { on: true, freq: 'never', steps: [50, 100], end: false }, don = amt => [{ kind: 'donation', amt, date: '2026-12-10' }];
  assert.deepEqual(keys(base({ maaser: m }, { items: don(500) })), ['maaser:2026:50']);
  assert.deepEqual(keys(base({ maaser: { ...m, skip: { y: 2026, s: [50] } } }, { items: don(500) })), []);
  assert.deepEqual(keys(base({ maaser: m }, { items: don(800) })), ['maaser:2026:100']);
  assert.deepEqual(keys(base({ maaser: { ...m, end: true } })), ['maaser:2026:end']);
  const log = { entries: [{ at: '2026-12-15T13:24:00Z', status: 'sent', route: 'end' }] };
  assert.deepEqual(keys(base({ maaser: { ...m, end: true, freq: 'week' } }, { log })), ['maaser:remind']); // 7 calendar days
  assert.deepEqual(keys(base({ maaser: { ...m, end: true, freq: '2weeks' } }, { log })), []);
  assert.deepEqual(keys(base({ maaser: { ...m, freq: 'week' }, hold: { 'maaser:remind': '2026-12-21T09:00:00Z' } }, { log: { sent: { 'maaser:remind': '2026-12-01T06:52:00Z' } } })), []);
});

test('goals: one mail when reached, not for goals reached before she turned it on', () => {
  const goals = [{ id: 'a', name: 'טיסה', target: 1000 }, { id: 'b', name: 'מחשב', target: 9000 }];
  const d = mail => base(mail, { settings: { goals } });
  assert.deepEqual(goalsState(d()).map(g => g.reached), [true, false]);
  assert.deepEqual(keys(d({ goals: { on: true } })), ['goal:a']);
  assert.deepEqual(keys(d({ goals: { on: true, skip: ['a'] } })), []);
});

test('report: start of the month or of the week, once', () => {
  const mo = { report: { on: true, every: 'month' } }, wk = { report: { on: true, every: 'week' } };
  assert.deepEqual(keys(base(mo)), []);
  assert.deepEqual(keys(base(mo), new Date('2027-01-01T06:52:00Z')), ['report:2026-12']);
  assert.deepEqual(keys(base(wk)), ['report:w:2026-12-20']);
  assert.deepEqual(keys(base(wk, { log: { sent: { 'report:w:2026-12-20': 'x' } } })), []);
  assert.equal(monthCalc(base(), '2026-12').save, -100);
});

test('maaser mails never carry numbers of the living fund', () => {
  const d = base({ maaser: { on: true, freq: 'week', steps: [] , end: false } });
  assert.doesNotMatch(JSON.stringify(mailsView(d, NOW)), /קופ|460/);
});

test('check-send refuses a mail that is not due', () => {
  const d = base({ living: { on: true, steps: [90] } });
  assert.equal(guardrails(d, NOW, {}, 'living:2026-12:90').maySendNow, true);
  assert.equal(guardrails(d, NOW, {}, 'living:2026-12:70').blocks[0].rule, 'not-due');
});

test('holidays are quiet too, and the chosen hour sets the schedule', () => {
  assert.equal(isShabbat(new Date('2026-09-20T13:00:00Z')), true);  // eve of Yom Kippur 5787, 16:00
  assert.equal(isShabbat(new Date('2026-09-21T09:00:00Z')), true);  // Yom Kippur
  assert.equal(isShabbat(new Date('2026-09-22T09:00:00Z')), false);
  assert.equal(isShabbat(new Date('2027-04-22T09:00:00Z')), true);  // Pesach 5787
  assert.deepEqual(scheduleView({ settings: { sendHour: '17:00' } }, NOW), { sendHour: '17:00', cron: 'CRON_TZ=Asia/Jerusalem 52 16 * * *', laterToday: true });
  assert.equal(scheduleView({ settings: {} }, NOW).laterToday, false);
});

test('email: numbers come from the data, user words are escaped, button text stays white', async () => {
  const { renderEmail } = await import('./email.mjs');
  const [docs, now] = fx('gentle');
  const mail = mailsView(docs, now).mails[0];
  const e = renderEmail({ subject: 'נשארו 1,200 ₪', paragraphs: ['היי,', 'טקסט <b>x</b>'] }, mail);
  assert.match(e.htmlBody, /₪1,200/);
  assert.match(e.htmlBody, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(e.htmlBody, /<span style="color:#ffffff;">לרשום תרומה<\/span>/);
  assert.doesNotMatch(e.htmlBody, /<img [^>]*src="http/); // Gmail drops outside images; only the inline logo
  assert.match(e.body, /#donate/);
  assert.throws(() => renderEmail({ subject: 'x' }, undefined));
  const all = { living: { on: true, steps: [90] }, month: { on: true, steps: [90] }, goals: { on: true }, report: { on: true, every: 'week' } };
  for (const m of mailsView(base(all, { settings: { goals: [{ id: 'a', name: '<i>x', target: 10 }] } }), NOW).mails) assert.doesNotMatch(renderEmail({}, m).htmlBody, /undefined|NaN|<i>/);
});

test('other users: mail only to the verified sign-in address, never a typed one', () => {
  const docs = { settings: { emailAuto: true, emailTo: 'someone.else@example.com', accountEmail: 'teacher@example.com' }, months: {} };
  assert.equal(settingsView(docs, { owner: false }).to, 'teacher@example.com');
  assert.equal(settingsView(docs, {}).to, 'someone.else@example.com'); // the owner keeps the address she typed
  const none = { settings: { emailAuto: true, emailTo: 'someone.else@example.com' }, months: {} };
  assert.equal(settingsView(none, { owner: false }).to, null);
  assert.ok(guardrails(none, new Date('2026-12-22T07:00:00Z'), { owner: false }).blocks.some(b => b.rule === 'no-address'));
});

test('other users: at most 3 mails a day; the owner has no general cap', () => {
  const sent = at => ({ at, status: 'sent', key: 'month:x', topic: 'month' });
  const docs = { settings: { emailAuto: true, accountEmail: 't@example.com', quietShabbat: false }, months: {},
    log: { entries: [sent('2026-12-22T05:00:00Z'), sent('2026-12-22T06:00:00Z'), sent('2026-12-22T07:00:00Z')], sent: {} } };
  const now = new Date('2026-12-22T09:00:00Z');
  assert.ok(guardrails(docs, now, { owner: false }).blocks.some(b => b.rule === 'daily-cap'));
  assert.ok(!guardrails(docs, now, {}).blocks.some(b => b.rule === 'daily-cap'));
  assert.ok(!guardrails(docs, new Date('2026-12-23T09:00:00Z'), { owner: false }).blocks.some(b => b.rule === 'daily-cap'));
});
