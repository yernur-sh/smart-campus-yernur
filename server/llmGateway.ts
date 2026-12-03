import { checkInput, checkOutput, ruleBasedExplanation, type ExplanationInput } from '../src/lib/assistant/schema';
import { composePrompt } from '../src/lib/assistant/instructions';
import { MOCK_SCENARIOS, runOfflineModel, type MockScenario } from '../src/lib/assistant/offlineModel';

/**
 * Server-side gateway between the app and a language model.
 * The provider key lives only in process.env on the server.
 */
export interface GatewayConfig {
  provider: 'offline-mock' | 'http';
  endpoint?: string;
  apiKey?: string;
  timeoutMs: number;
}

export type Origin = 'offline-mock' | 'http-model' | 'rule-fallback';

export type GatewayReply =
  | { code: 200; payload: { explanation: string; origin: Origin; fallbackReason?: string } }
  | { code: 400; payload: { problem: string } };

export function readGatewayConfig(env: NodeJS.ProcessEnv): GatewayConfig {
  const ms = Number.parseInt(env.ASSISTANT_TIMEOUT_MS ?? '', 10);
  return {
    provider: env.ASSISTANT_PROVIDER === 'http' ? 'http' : 'offline-mock',
    endpoint: env.ASSISTANT_ENDPOINT,
    apiKey: env.ASSISTANT_API_KEY,
    timeoutMs: ms >= 100 && ms <= 8000 ? ms : 2500,
  };
}

export function toScenario(value: unknown): MockScenario {
  return MOCK_SCENARIOS.includes(value as MockScenario) ? (value as MockScenario) : 'ok';
}

async function askHttpModel(input: ExplanationInput, config: GatewayConfig, signal: AbortSignal): Promise<unknown> {
  if (!config.apiKey) throw new Error('No API key is configured on the server.');
  if (!config.endpoint) throw new Error('No model endpoint is configured on the server.');
  const res = await fetch(config.endpoint, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify(composePrompt(input)),
  });
  if (!res.ok) throw new Error(`Model endpoint answered ${res.status}.`);
  return await res.json();
}

export async function explainDecision(
  body: unknown,
  config: GatewayConfig,
  scenario: MockScenario = 'ok',
): Promise<GatewayReply> {
  const input = checkInput(body);
  if (!input.valid) return { code: 400, payload: { problem: input.problem } };

  const signal = AbortSignal.timeout(config.timeoutMs);
  const ruleFallback = (why: string): GatewayReply => ({
    code: 200,
    payload: { explanation: ruleBasedExplanation(input.data), origin: 'rule-fallback', fallbackReason: why },
  });

  let raw: unknown;
  try {
    raw =
      config.provider === 'http'
        ? await askHttpModel(input.data, config, signal)
        : await runOfflineModel(input.data, scenario, signal);
  } catch (err) {
    if (signal.aborted) return ruleFallback(`The model did not reply within ${config.timeoutMs} ms.`);
    return ruleFallback(err instanceof Error ? err.message : 'The model call failed.');
  }

  const out = checkOutput(raw, input.data);
  if (!out.valid) return ruleFallback(`The model reply was discarded: ${out.problem}`);
  return {
    code: 200,
    payload: { explanation: out.data, origin: config.provider === 'http' ? 'http-model' : 'offline-mock' },
  };
}
