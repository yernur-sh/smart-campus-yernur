import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { ASSISTANT_RULES } from '../src/lib/assistant/schema';
import { explainDecision, readGatewayConfig, toScenario } from './llmGateway';

export const ASSISTANT_ROUTE = '/api/availability-explanation';

function reply(res: ServerResponse, status: number, data: object) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function collect(req: IncomingMessage): Promise<{ text: string; oversized: boolean }> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (Buffer.byteLength(text) > ASSISTANT_RULES.maxBodyBytes) return { text: '', oversized: true };
  }
  return { text, oversized: false };
}

/** POST handler; kept separate from Vite so the tests can mount it on a plain http server. */
export async function assistantRoute(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== 'POST') return reply(res, 405, { problem: 'Only POST is allowed.' });
  if (!String(req.headers['content-type']).includes('application/json')) {
    return reply(res, 415, { problem: 'Send JSON.' });
  }
  const { text, oversized } = await collect(req);
  if (oversized) {
    res.setHeader('Connection', 'close');
    return reply(res, 413, { problem: `The request is larger than ${ASSISTANT_RULES.maxBodyBytes} bytes.` });
  }
  if (!text.trim()) return reply(res, 400, { problem: 'The request is empty.' });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return reply(res, 400, { problem: 'The request is not valid JSON.' });
  }
  const config = readGatewayConfig(process.env);
  // The scenario header only selects behaviour of the offline mock (classroom demo).
  const scenario = config.provider === 'offline-mock' ? toScenario(req.headers['x-mock-scenario']) : 'ok';
  const result = await explainDecision(body, config, scenario);
  reply(res, result.code, result.payload);
}

export function assistantPlugin(): Plugin {
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    assistantRoute(req, res).catch(() => reply(res, 500, { problem: 'Assistant route failed.' }));
  };
  return {
    name: 'smart-campus-assistant-route',
    configureServer: (server) => void server.middlewares.use(ASSISTANT_ROUTE, handle),
    configurePreviewServer: (server) => void server.middlewares.use(ASSISTANT_ROUTE, handle),
  };
}
