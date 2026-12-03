import type { ReasonCode } from '../booking';
import { formatTime } from '../clock';
import type { ExplanationInput, ExplanationOutput } from './schema';

/**
 * OFFLINE MOCK MODEL - clearly not a real LLM. It writes a reply from the
 * structured facts so the contract can be shown without an API key.
 * Non-"ok" scenarios exist only to demonstrate failure handling.
 */
export const MOCK_SCENARIOS = ['ok', 'timeout', 'api-error', 'wrong-status', 'made-up-booking'] as const;
export type MockScenario = (typeof MOCK_SCENARIOS)[number];

const DETAIL: Record<ReasonCode, string> = {
  free: 'No booking rule stops this request, so you can go ahead and plan your session',
  'room-blocked': 'The room has been blocked, so every time slot is closed for now',
  'bad-interval': 'Pick a start that is earlier than the end and keep both inside the day',
  'in-the-past': 'The start has already passed, so choose a start later than the current time',
  'over-limit': 'A single request can be 120 minutes at most, so try a shorter slot',
  clash: 'Another booking already uses part of this slot, although starting right when it ends is fine',
};

export function offlineAnswer(input: ExplanationInput): ExplanationOutput {
  const when = `${formatTime(input.startMinute)}-${formatTime(input.endMinute)}`;
  const status = input.isAvailable ? 'is available' : 'is not available';
  return { explanation: `${input.room} ${status} for ${when}. ${DETAIL[input.reasonCode]}.` };
}

export async function runOfflineModel(input: ExplanationInput, scenario: MockScenario, signal: AbortSignal): Promise<unknown> {
  const delay = scenario === 'timeout' ? 30_000 : 120;
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, delay);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      reject(signal.reason);
    }, { once: true });
  });
  if (scenario === 'api-error') throw new Error('Mock provider error: HTTP 502 Bad Gateway.');
  if (scenario === 'wrong-status') return { explanation: `Good news, ${input.room} is available for you.` };
  if (scenario === 'made-up-booking') {
    return { explanation: `${input.room} is not available because the Chess Society meets there 3:00 PM-4:00 PM.` };
  }
  return offlineAnswer(input);
}
