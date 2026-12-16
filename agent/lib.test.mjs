// node --test   (synthetic data only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { settingsView, maaserView, donationsView, historyView, guardrails, cleanText, isShabbat } from './lib.mjs';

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
  assert.equal(guardrails(...fx('too-soon')).blocks[0].rule, 'too-soon');
  assert.equal(guardrails(...fx('off')).blocks[0].rule, 'emailAuto-off');
  assert.equal(settingsView(...[fx('off')[0]]).emailAuto, false);
});

test('Shabbat window in Israel time', () => {
  assert.equal(isShabbat(new Date('2026-12-18T14:00:00Z')), true);  // Fri 16:00
  assert.equal(isShabbat(new Date('2026-12-19T20:00:00Z')), false); // Sat 22:00
  assert.equal(isShabbat(new Date('2026-12-17T10:00:00Z')), false); // Thu
});

test('email: numbers come from the data, user words are escaped, button text stays white', async () => {
  const { renderEmail } = await import('./email.mjs');
  const [docs, now] = fx('gentle');
  const e = renderEmail({ route: 'gentle', subject: 'נשארו 1,200 ₪', paragraphs: ['היי,', 'טקסט <b>x</b>'] }, maaserView(docs, now));
  assert.match(e.htmlBody, /₪1,200/);
  assert.match(e.htmlBody, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(e.htmlBody, /<span style="color:#ffffff;">לרשום תרומה<\/span>/);
  assert.doesNotMatch(e.htmlBody, /<img [^>]*src="http/); // Gmail drops outside images; only the inline logo
  assert.match(e.body, /#donate/);
  assert.throws(() => renderEmail({ route: 'none', subject: 'x', paragraphs: ['x'] }, maaserView(docs, now)));
});
