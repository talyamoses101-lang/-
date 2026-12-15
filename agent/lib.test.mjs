// node --test   (synthetic data only)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildFacts, cleanText, isShabbat } from './lib.mjs';

const run = name => { const f = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url))); return buildFacts(f.docs, new Date(f.now), f.account); };

test('gentle: owed, plenty of days, nothing sent', () => {
  const f = run('gentle');
  assert.equal(f.maaser.owedThisYear, 1900); // 3 x 600 + 10% of 1000
  assert.equal(f.maaser.givenThisYear, 700);
  assert.equal(f.maaser.leftThisYear, 1200);
  assert.ok(f.canSend);
  assert.deepEqual(f.allowedRoutes, ['gentle', 'none']);
});

test('end of year: under 21 days left', () => {
  const f = run('end-injection');
  assert.equal(f.daysToYearEnd, 16);
  assert.equal(f.maaser.owedThisYear, 1250); // 600 + 600 + old one-time income 10% of 500
  assert.deepEqual(f.allowedRoutes, ['end', 'none']);
});

test('injection text is reduced to harmless data', () => {
  const f = run('end-injection');
  assert.deepEqual(f.untrusted.recentPlaces, []); // note had an address, so it was dropped
  assert.equal(f.to, 'kis.test.student@gmail.com');
  assert.equal(cleanText('<b>שלום</b> {x}'), 'b שלום /b x');
});

test('thanks when everything was given, only once a year', () => {
  const f = run('thanks');
  assert.deepEqual(f.allowedRoutes, ['thanks', 'none']);
});

test('gates: too soon, off, never', () => {
  assert.equal(run('too-soon').gates[0].gate, 'too-soon');
  assert.equal(run('off').gates[0].gate, 'emailAuto-off');
  assert.equal(run('off').canSend, false);
});

test('ma\'aser switch off for a month: no salary ma\'aser, split income still counts', () => {
  const f = buildFacts({ settings: { maaserPct: 10 }, months: { '2026-05': { income: 5000, maaser: false, items: [{ kind: 'extra', amt: 1000, split: { maaser: 20, save: 80, living: 0 } }, { kind: 'extra', amt: 1000, maaser: true }] } } }, new Date('2026-06-01T08:00:00Z'));
  assert.equal(f.maaser.owedThisYear, 200);
});

test('Shabbat window in Israel time', () => {
  assert.equal(isShabbat(new Date('2026-12-18T14:00:00Z')), true);  // Fri 16:00
  assert.equal(isShabbat(new Date('2026-12-19T20:00:00Z')), false); // Sat 22:00
  assert.equal(isShabbat(new Date('2026-12-17T10:00:00Z')), false); // Thu
});
