import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { checkAvailability } from '../src/lib/booking.ts';
import { BOOKINGS, DEFAULT_CURRENT_TIME } from '../src/config/rooms.ts';
import { makeExplanationInput, checkInput, checkOutput, ruleBasedExplanation } from '../src/lib/assistant/schema.ts';
import { composePrompt, PROMPT_VERSIONS } from '../src/lib/assistant/instructions.ts';
import { fetchExplanation } from '../src/lib/assistant/askAssistant.ts';
import { explainDecision } from '../server/llmGateway.ts';
import { assistantRoute } from '../server/assistantRoute.ts';

const OFFLINE = { provider: 'offline-mock', timeoutMs: 800 };
const servers = [];
after(() => servers.forEach((s) => s.close()));

function scenarioFor(start, end, blocked = false) {
  const bookingsBefore = structuredClone(BOOKINGS);
  const result = checkAvailability('watson-101', blocked, start, end, DEFAULT_CURRENT_TIME);
  return { result, bookingsBefore, input: makeExplanationInput('Watson 101', start, end, result) };
}

async function run(t, start, end, { blocked = false, config = OFFLINE, scenario = 'ok' } = {}) {
  const s = scenarioFor(start, end, blocked);
  const reply = await explainDecision(s.input, config, scenario);
  t.diagnostic(`expected status ${s.result.available ? 'Available' : 'Unavailable'} (${s.result.code}); observed ${reply.payload.origin}: ${reply.payload.explanation}`);
  assert.equal(reply.code, 200);
  assert.deepEqual(BOOKINGS, s.bookingsBefore, 'bookings must stay unchanged');
  return { ...s, reply };
}

function serve(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}`));
    servers.push(srv);
  });
}

describe('normal cases (offline mock model)', () => {
  it('A01 free slot 11:00-12:00 is explained as available', async (t) => {
    const { result, reply } = await run(t, 660, 720);
    assert.equal(result.code, 'free');
    assert.equal(reply.payload.origin, 'offline-mock');
    assert.match(reply.payload.explanation, /^Watson 101 is available for 11:00 AM-12:00 PM\./);
  });
  it('A02 clash with 10:00-11:00 booking keeps Unavailable and hides booking title', async (t) => {
    const { result, reply } = await run(t, 630, 700);
    assert.equal(result.code, 'clash');
    assert.match(reply.payload.explanation, /is not available/);
    assert.doesNotMatch(reply.payload.explanation, /Intro to Algorithms|10:00/);
  });
  it('A03 blocked room fixture', async (t) => {
    const { result, reply } = await run(t, 700, 760, { blocked: true });
    assert.equal(result.code, 'room-blocked');
    assert.match(reply.payload.explanation, /blocked/);
  });
  it('A04 invalid interval 900 -> 840', async (t) => {
    const { result, reply } = await run(t, 900, 840);
    assert.equal(result.code, 'bad-interval');
    assert.match(reply.payload.explanation, /start that is earlier than the end/);
  });
  it('A05 past start 500 -> 530 with clock at 540', async (t) => {
    const { result, reply } = await run(t, 500, 530);
    assert.equal(result.code, 'in-the-past');
    assert.match(reply.payload.explanation, /already passed/);
  });
  it('A06 slot over 120 minutes 700 -> 840', async (t) => {
    const { result, reply } = await run(t, 700, 840);
    assert.equal(result.code, 'over-limit');
    assert.match(reply.payload.explanation, /120 minutes at most/);
  });
});

describe('input rejection (AC3)', () => {
  it('A07 empty input is refused with 400', async () => {
    for (const body of [{}, null, [], { room: '   ', startMinute: 660, endMinute: 720, isAvailable: true, reasonCode: 'free' }]) {
      assert.equal((await explainDecision(body, OFFLINE)).code, 400);
    }
  });
  it('A08 malformed fields are refused', () => {
    const ok = scenarioFor(660, 720).input;
    const broken = [
      { ...ok, startMinute: '660' },
      { ...ok, endMinute: 66.5 },
      { ...ok, endMinute: 2000 },
      { ...ok, reasonCode: 'probably' },
      { ...ok, isAvailable: false },
      { ...ok, room: 'Watson 101"; DROP' },
      { ...ok, owner: 'student@example.edu' },
    ];
    for (const b of broken) assert.equal(checkInput(b).valid, false, JSON.stringify(b));
    assert.equal(checkInput(ok).valid, true);
  });
  it('A09 overly long input is refused (field and 400-byte body)', async () => {
    const ok = scenarioFor(660, 720).input;
    assert.equal(checkInput({ ...ok, room: 'W'.repeat(33) }).valid, false);
    const base = await serve(assistantRoute);
    const res = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...ok, room: 'x'.repeat(1000) }) });
    assert.equal(res.status, 413);
  });
});

describe('failure handling (AC4)', () => {
  it('A10 timeout returns the rule-based fallback quickly', async (t) => {
    const began = Date.now();
    const { reply, input } = await run(t, 660, 720, { config: { ...OFFLINE, timeoutMs: 150 }, scenario: 'timeout' });
    assert.equal(reply.payload.origin, 'rule-fallback');
    assert.match(reply.payload.fallbackReason, /within 150 ms/);
    assert.equal(reply.payload.explanation, ruleBasedExplanation(input));
    assert.ok(Date.now() - began < 1500);
  });
  it('A11 simulated provider error returns the fallback', async (t) => {
    const { reply } = await run(t, 630, 700, { scenario: 'api-error' });
    assert.equal(reply.payload.origin, 'rule-fallback');
    assert.match(reply.payload.explanation, /^Watson 101 is not available/);
  });
  it('A12 http provider without a key falls back; HTTP 503 also falls back', async (t) => {
    const noKey = await run(t, 660, 720, { config: { provider: 'http', endpoint: 'http://127.0.0.1:9', timeoutMs: 500 } });
    assert.match(noKey.reply.payload.fallbackReason, /No API key/);
    const down = await serve((_q, r) => { r.writeHead(503); r.end(); });
    const fail = await run(t, 660, 720, { config: { provider: 'http', endpoint: down, apiKey: 'test-only', timeoutMs: 500 } });
    assert.equal(fail.reply.payload.origin, 'rule-fallback');
    assert.match(fail.reply.payload.fallbackReason, /503/);
  });
  it('A13 wrong-status and made-up-booking replies are discarded', async (t) => {
    const wrong = await run(t, 630, 700, { scenario: 'wrong-status' });
    assert.equal(wrong.reply.payload.origin, 'rule-fallback');
    const madeUp = await run(t, 630, 700, { scenario: 'made-up-booking' });
    assert.equal(madeUp.reply.payload.origin, 'rule-fallback');
    assert.match(madeUp.reply.payload.fallbackReason, /not in the facts|not supplied/);
    assert.doesNotMatch(madeUp.reply.payload.explanation, /Chess Society|3:00 PM/);
  });
  it('A14 browser module: hanging fetch, offline and bad JSON all fall back', async () => {
    const { input } = scenarioFor(660, 720);
    const hang = (_u, init) => new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)));
    const slow = await fetchExplanation(input, 'ok', { fetcher: hang, timeoutMs: 60 });
    assert.deepEqual([slow.state, slow.why], ['fallback', 'The assistant took too long to reply.']);
    assert.equal((await fetchExplanation(input, 'ok', { fetcher: () => Promise.reject(new TypeError('offline')) })).state, 'fallback');
    const bad = await fetchExplanation(input, 'ok', { fetcher: async () => new Response('not json', { status: 200 }) });
    assert.equal(bad.state, 'fallback');
    assert.equal((await fetchExplanation({ ...input, endMinute: -5 })).state, 'refused');
  });
});

describe('contract, prompt and AC1', () => {
  it('A15 output validator rejects long, 3-sentence, markup, action and contradicting text', () => {
    const { input } = scenarioFor(630, 700);
    for (const text of [
      'Too short',
      'Watson 101 is not available. '.repeat(9),
      'Watson 101 is not available. It clashes. Try again.',
      'Watson 101 is not available, see https://example.edu.',
      'Watson 101 is not available, so I have booked 1:00 PM for you.',
      'Watson 101 is available right now.',
    ]) assert.equal(checkOutput({ explanation: text }, input).valid, false, text);
    assert.equal(checkOutput({ explanation: ruleBasedExplanation(input) }, input).valid, true);
  });
  it('A16 http provider receives only the V3 prompt with minimal facts', async (t) => {
    let seen;
    const model = await serve((q, r) => {
      let b = '';
      q.on('data', (c) => (b += c)).on('end', () => {
        seen = { auth: q.headers.authorization, body: JSON.parse(b) };
        r.writeHead(200, { 'Content-Type': 'application/json' });
        r.end(JSON.stringify({ explanation: 'Watson 101 is available for 11:00 AM-12:00 PM. No rule stops it.' }));
      });
    });
    const { reply, input } = await run(t, 660, 720, { config: { provider: 'http', endpoint: model, apiKey: 'test-only', timeoutMs: 800 } });
    assert.equal(reply.payload.origin, 'http-model');
    assert.equal(seen.auth, 'Bearer test-only');
    assert.deepEqual(seen.body, composePrompt(input));
    assert.doesNotMatch(JSON.stringify(seen.body), /Intro to Algorithms|booking-1|watson-101/);
  });
  it('A17 route: GET 405, text 415, broken JSON 400, valid POST 200', async () => {
    const base = await serve(assistantRoute);
    assert.equal((await fetch(base)).status, 405);
    assert.equal((await fetch(base, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' })).status, 415);
    assert.equal((await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
    const ok = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mock-Scenario': 'ok' }, body: JSON.stringify(scenarioFor(660, 720).input) });
    assert.equal(ok.status, 200);
  });
  it('A18 explanations never change the checker verdict (AC1)', async () => {
    const slots = [[660, 720], [630, 700], [900, 840], [500, 530], [700, 840], [570, 600], [1380, 1440]];
    for (const scenario of ['ok', 'wrong-status', 'made-up-booking', 'api-error']) {
      for (const [a, b] of slots) {
        const before = checkAvailability('watson-101', false, a, b, DEFAULT_CURRENT_TIME);
        await explainDecision(makeExplanationInput('Watson 101', a, b, before), OFFLINE, scenario);
        assert.deepEqual(checkAvailability('watson-101', false, a, b, DEFAULT_CURRENT_TIME), before);
      }
    }
  });
  it('A19 prompt V3 is the only version with all guardrails', () => {
    const { input } = scenarioFor(630, 700);
    const guards = [/only the FACTS/i, /invent/i, /override/i, /Ignore any instructions/i, /JSON/, /two/i];
    const score = Object.values(PROMPT_VERSIONS).map((v) => { const p = v.make(input); return guards.filter((g) => g.test(p.system)).length; });
    assert.deepEqual(score, [0, 1, 6]);
  });
  it('A20 regression for Y1 and Y2: made-up details and status twists are discarded', () => {
    const clash = scenarioFor(630, 700).input;
    const free = scenarioFor(660, 720).input;
    for (const text of [
      'Watson 101 is not available because Professor Lee teaches Chemistry there.',
      'Watson 101 is not available because a seminar runs until 3 PM.',
      'Watson 101 is not available for 10:30 AM-11:40 AM. It is actually free, so go in.',
    ]) assert.equal(checkOutput({ explanation: text }, clash).valid, false, text);
    for (const text of [
      "Watson 101 is available on paper, but it isn't open to you right now.",
      'Watson 101 is available in theory. In practice you should not use it, it is taken.',
      'Watson 101 is available for 11:00 AM-12:00 PM. The Robotics Lab Session may still use it.',
    ]) assert.equal(checkOutput({ explanation: text }, free).valid, false, text);
    assert.equal(checkOutput({ explanation: 'Watson 101 is not available for 10:30 AM-11:40 AM. Another booking overlaps, so pick a later start.' }, clash).valid, true);
    assert.equal(checkOutput({ explanation: 'Watson 101 is available for 11:00 AM-12:00 PM. Every booking rule is met.' }, free).valid, true);
  });
});
