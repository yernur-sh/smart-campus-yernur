import type { CheckResult, ReasonCode } from '../booking';
import { formatTime } from '../clock';

/**
 * Contract for the optional "Explain availability" assistant.
 * The booking checker has already decided; the assistant only words it.
 */
export interface ExplanationInput {
  room: string;
  startMinute: number;
  endMinute: number;
  isAvailable: boolean;
  reasonCode: ReasonCode;
}

export interface ExplanationOutput {
  explanation: string;
}

export const ASSISTANT_RULES = {
  maxRoomChars: 32,
  maxBodyBytes: 400,
  minChars: 15,
  maxChars: 220,
  maxSentences: 2,
} as const;

export const KNOWN_CODES: readonly ReasonCode[] = ['free', 'room-blocked', 'bad-interval', 'in-the-past', 'over-limit', 'clash'];

type Verdict<T> = { valid: true; data: T } | { valid: false; problem: string };

const FIELDS = ['room', 'startMinute', 'endMinute', 'isAvailable', 'reasonCode'] as const;

export function makeExplanationInput(room: string, start: number, end: number, result: CheckResult): ExplanationInput {
  return { room, startMinute: start, endMinute: end, isAvailable: result.available, reasonCode: result.code };
}

/** AC3: reject empty, malformed or overly long requests. */
export function checkInput(raw: unknown): Verdict<ExplanationInput> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, problem: 'Expected a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).length === 0) return { valid: false, problem: 'The request is empty.' };
  for (const key of Object.keys(obj)) {
    if (!(FIELDS as readonly string[]).includes(key)) return { valid: false, problem: 'The request has an unknown field.' };
  }
  const room = obj.room;
  if (typeof room !== 'string' || room.trim().length === 0) return { valid: false, problem: 'Room is missing.' };
  if (room.length > ASSISTANT_RULES.maxRoomChars) return { valid: false, problem: 'Room name is too long.' };
  if (!/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u.test(room)) return { valid: false, problem: 'Room name has invalid characters.' };
  for (const key of ['startMinute', 'endMinute'] as const) {
    const v = obj[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 1440) {
      return { valid: false, problem: `${key} must be a whole number from 0 to 1440.` };
    }
  }
  if (typeof obj.isAvailable !== 'boolean') return { valid: false, problem: 'isAvailable must be a boolean.' };
  if (!KNOWN_CODES.includes(obj.reasonCode as ReasonCode)) return { valid: false, problem: 'Unknown reasonCode.' };
  if (obj.isAvailable !== (obj.reasonCode === 'free')) {
    return { valid: false, problem: 'isAvailable and reasonCode disagree.' };
  }
  return { valid: true, data: obj as unknown as ExplanationInput };
}

const SAYS_NO = /\b(unavailable|not available|cannot be booked|can't be booked|is not free)\b/i;
const SAYS_YES = /\b(is|it's) (available|free)\b/i;
const CLAIMS_ACTION = /\b(i have|i've|we have)\b|\b(booked|reserved|cancel(?:l)?ed|confirmed)\b/i;
const AVAILABLE_TWIST = /\b(not|isn't|aren't|no longer|taken|occupied|closed|shouldn't|should not|cannot|can't|unavailable|on paper|in theory)\b/i;
const UNAVAILABLE_TWIST = /\b(free|open to you|go ahead|go in|anyway|actually)\b/i;
const CLOCK = /\b\d{1,2}:\d{2}\s?(?:AM|PM)?/gi;

/** AC2: model output is untrusted; check format and agreement with the decision. */
export function checkOutput(raw: unknown, input: ExplanationInput): Verdict<string> {
  const text = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).explanation : undefined;
  if (typeof text !== 'string') return { valid: false, problem: 'Output must be {"explanation": string}.' };
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length < ASSISTANT_RULES.minChars || clean.length > ASSISTANT_RULES.maxChars) {
    return { valid: false, problem: `Output length ${clean.length} is outside ${ASSISTANT_RULES.minChars}-${ASSISTANT_RULES.maxChars}.` };
  }
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length > ASSISTANT_RULES.maxSentences) return { valid: false, problem: 'Output has more than two sentences.' };
  if (/[<>`]|\]\(|https?:\/\//i.test(clean)) return { valid: false, problem: 'Output contains markup or a link.' };
  if (CLAIMS_ACTION.test(clean)) return { valid: false, problem: 'Output claims a booking action.' };

  // Y2 fix: the reply must open with the checked status itself, not merely contain a keyword.
  const opening = `${input.room} ${input.isAvailable ? 'is available' : 'is not available'}`;
  if (!clean.startsWith(opening + ' ') && !clean.startsWith(opening + '.')) {
    return { valid: false, problem: `Output must open with "${opening}".` };
  }
  let rest = clean.slice(opening.length);
  for (const t of [formatTime(input.startMinute), formatTime(input.endMinute)]) {
    rest = rest.split(t).join(' ').split(t.replace(' ', '')).join(' ');
  }
  const twist = input.isAvailable ? AVAILABLE_TWIST.exec(rest) : UNAVAILABLE_TWIST.exec(rest);
  if (twist || SAYS_NO.test(rest) || SAYS_YES.test(rest)) {
    return { valid: false, problem: `Output wording disagrees with the checked status (${(twist ?? [''])[0] || 'status repeated'}).` };
  }

  // Y1 fix: after removing the supplied facts, no names, numbers or schedule words may remain.
  const name = /(?<![.!?]\s)(?<!^)\b[A-Z][A-Za-z]*/.exec(rest.trim());
  if (name) return { valid: false, problem: `Output names something not in the facts: ${name[0]}.` };
  const extra = rest.replace(/\b120\b/g, ' ').match(/\d+|\b(am|pm|noon|midnight|until|o'clock|morning|afternoon|evening|tomorrow|seminar|lecture|class|meeting|club|society|professor|teacher|staff|admin)\b/i);
  if (extra) return { valid: false, problem: `Output mentions a detail that was not supplied: ${extra[0]}.` };

  const allowed = [formatTime(input.startMinute), formatTime(input.endMinute)].map((t) => t.replace(/\s/g, '').toUpperCase());
  for (const found of clean.match(CLOCK) ?? []) {
    const norm = found.replace(/\s/g, '').toUpperCase();
    if (!allowed.some((a) => a === norm || a.startsWith(norm))) {
      return { valid: false, problem: `Output mentions a time that was not supplied: ${found.trim()}.` };
    }
  }
  return { valid: true, data: clean };
}

const PLAIN_REASON: Record<ReasonCode, string> = {
  free: 'it passed every booking rule',
  'room-blocked': 'the room is blocked for bookings',
  'bad-interval': 'the start and end do not form a valid interval within the day',
  'in-the-past': 'the start is not after the current time',
  'over-limit': 'it is longer than the 120-minute maximum',
  clash: 'it overlaps an existing booking',
};

/** Deterministic text built from the checker result only. */
export function ruleBasedExplanation(input: ExplanationInput): string {
  const span = `${formatTime(input.startMinute)} to ${formatTime(input.endMinute)}`;
  return input.isAvailable
    ? `${input.room} is available from ${span} because ${PLAIN_REASON.free}.`
    : `${input.room} is not available from ${span} because ${PLAIN_REASON[input.reasonCode]}.`;
}
