// Issue #2 regression: over-limit message for 121 minutes and the
// neighbouring rules that must not change (0/120 minutes, clash, blocked, touching).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAvailability } from '../src/lib/booking.ts';

const NOW = 540; // 9:00 AM
const ROOM = 'watson-101';
const bookings = Object.freeze([
  Object.freeze({ id: 'r1', roomId: ROOM, title: 'Intro to Algorithms', start: 600, end: 660 }),
]);
const check = (start, end, blocked = false) =>
  evaluateAvailability(bookings, ROOM, blocked, start, end, NOW);

describe('Issue #2 - duration limit', () => {
  it('R1 0 minutes 1:00 PM -> 1:00 PM is a bad interval', () => {
    const res = check(780, 780);
    assert.equal(res.code, 'bad-interval');
    assert.equal(res.available, false);
  });

  it('R2 exactly 120 minutes 1:00 PM -> 3:00 PM is free', () => {
    const res = check(780, 900);
    assert.equal(res.code, 'free');
    assert.equal(res.available, true);
  });

  it('R3 121 minutes 1:00 PM -> 3:01 PM explains the limit and the fix', () => {
    const res = check(780, 901);
    assert.equal(res.code, 'over-limit');
    assert.equal(res.available, false);
    assert.match(res.reason, /Too long: 121 minutes requested, 120 allowed/);
    assert.match(res.reason, /Shorten it by 1 minute -/); // singular, not "1 minutes"
    assert.match(res.reason, /end at 3:00 PM at the latest/);
  });

  it('R4 200 minutes uses plural minutes', () => {
    const res = check(720, 920);
    assert.equal(res.code, 'over-limit');
    assert.match(res.reason, /Shorten it by 80 minutes/);
    assert.match(res.reason, /end at 2:00 PM at the latest/);
  });
});

describe('Issue #2 - neighbouring rules stay the same', () => {
  it('R5 clash 10:30 AM -> 11:40 AM lists one conflict', () => {
    const res = check(630, 700);
    assert.equal(res.code, 'clash');
    assert.equal(res.conflicts.length, 1);
  });

  it('R6 blocked room wins even for a 121-minute request', () => {
    assert.equal(check(780, 901, true).code, 'room-blocked');
  });

  it('R7 touching intervals 9:30-10:00 AM and 11:00 AM-12:00 PM are free', () => {
    assert.equal(check(570, 600).available, true);
    assert.equal(check(660, 720).available, true);
  });

  it('R8 frozen booking list is identical after every check', () => {
    const snapshot = JSON.stringify(bookings);
    [[780, 780], [780, 900], [780, 901], [630, 700], [570, 600]].forEach(([s, e]) => check(s, e));
    assert.equal(JSON.stringify(bookings), snapshot);
    assert.equal(bookings.length, 1);
  });
});
