import { checkInput, checkOutput, ruleBasedExplanation, type ExplanationInput } from './schema';
import type { MockScenario } from './offlineModel';

export type AssistantView =
  | { state: 'generated'; text: string; origin: 'offline-mock' | 'http-model' }
  | { state: 'fallback'; text: string; why: string }
  | { state: 'refused'; why: string };

export const BROWSER_TIMEOUT_MS = 4000;

/**
 * Calls the server route; never holds an API key. Any failure turns into the
 * rule-based text so the student always gets an answer that matches the checker.
 */
export async function fetchExplanation(
  input: ExplanationInput,
  scenario: MockScenario = 'ok',
  opts: { fetcher?: typeof fetch; timeoutMs?: number; url?: string } = {},
): Promise<AssistantView> {
  const checked = checkInput(input);
  if (!checked.valid) return { state: 'refused', why: checked.problem };
  const fallback = (why: string): AssistantView => ({ state: 'fallback', text: ruleBasedExplanation(checked.data), why });

  try {
    const res = await (opts.fetcher ?? fetch)(opts.url ?? '/api/availability-explanation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mock-Scenario': scenario },
      body: JSON.stringify(checked.data),
      signal: AbortSignal.timeout(opts.timeoutMs ?? BROWSER_TIMEOUT_MS),
    });
    if (!res.ok) return fallback(`The assistant service answered ${res.status}.`);
    const payload = (await res.json()) as Record<string, unknown>;
    const out = checkOutput(payload, checked.data);
    if (!out.valid) return fallback('The assistant reply did not match the checked result.');
    if (payload.origin === 'offline-mock' || payload.origin === 'http-model') {
      return { state: 'generated', text: out.data, origin: payload.origin };
    }
    return fallback(typeof payload.fallbackReason === 'string' ? payload.fallbackReason : 'The model was not used.');
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    return fallback(name === 'TimeoutError' || name === 'AbortError' ? 'The assistant took too long to reply.' : 'The assistant service could not be reached.');
  }
}
