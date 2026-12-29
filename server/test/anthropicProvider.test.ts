import Anthropic from '@anthropic-ai/sdk';
import { RiskIndicatorOutput } from '@boit/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AnthropicProvider, type MessagesClient } from '../src/llm/anthropicProvider.ts';
import type { AgentError, SessionRequest } from '../src/llm/provider.ts';

type Message = Anthropic.Beta.Messages.BetaMessage;
type Params = Parameters<MessagesClient['create']>[0];

const reply = (stop_reason: Message['stop_reason'], content: unknown[]): Message =>
  ({
    model: 'claude-opus-5-6',
    stop_reason,
    content,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as Message;

/** No network: replays canned responses and keeps a copy of what was sent. */
function scripted(...replies: (Message | Error)[]) {
  const sent: Params[] = [];
  const client: MessagesClient = {
    create: async (params) => {
      sent.push(JSON.parse(JSON.stringify(params)) as Params); // As it would go over the wire.
      const next = replies.shift();
      if (!next || next instanceof Error) throw next ?? new Error('No reply left');
      return next;
    },
  };
  return { sent, provider: new AnthropicProvider('claude-opus-5-6', client) };
}

const request = (overrides: Partial<SessionRequest> = {}): SessionRequest => ({
  agentId: 'risk-indicator',
  attempt: 1,
  system: 'You are the Risk Indicator Agent.',
  input: { caseReference: 'X' },
  tools: [{ name: 'check_turnover', description: 'Checks turnover', args: z.object({}) }],
  outputSchema: RiskIndicatorOutput,
  feedback: [],
  signal: new AbortController().signal,
  ...overrides,
});

describe('AnthropicProvider', () => {
  it('runs the tool loop and replays the model’s own turn unchanged', async () => {
    const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
    const call = { type: 'tool_use', id: 'tu_1', name: 'check_turnover', input: {} };
    const { provider, sent } = scripted(
      reply('tool_use', [thinking, call]),
      reply('end_turn', [{ type: 'text', text: '{"riskLevel":"LOW"}' }]),
    );
    const session = provider.startSession(request());

    expect(await session.next([])).toMatchObject({
      type: 'TOOL_CALLS',
      calls: [{ id: 'tu_1', name: 'check_turnover', args: {} }],
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    const final = await session.next([
      { id: 'tu_1', name: 'check_turnover', args: {}, result: { assessment: 'PLAUSIBLE' }, isError: false },
    ]);

    expect(final).toMatchObject({ type: 'FINAL', output: { riskLevel: 'LOW' } });
    expect(sent[1]?.messages[1]).toEqual({ role: 'assistant', content: [thinking, call] });
    expect(sent[1]?.messages[2]).toMatchObject({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1' }] });
  });

  it('sends strict tools, an output schema and the case marked as data', async () => {
    const { provider, sent } = scripted(reply('end_turn', [{ type: 'text', text: '{}' }]));
    await provider.startSession(request({ feedback: ['confidence: required'] })).next([]);

    expect(sent[0]?.tools?.[0]).toMatchObject({ strict: true, input_schema: { type: 'object', additionalProperties: false } });
    expect(sent[0]?.output_config?.format).toMatchObject({ type: 'json_schema' });
    expect(sent[0]?.messages[0]?.content).toContain('<case_data>');
    expect(sent[0]?.messages[0]?.content).toContain('- confidence: required');
  });

  it.each([
    ['a refusal, which is final', reply('refusal', []), 'REFUSED', false],
    ['a truncated answer', reply('max_tokens', [{ type: 'text', text: '{"risk' }]), 'INVALID_OUTPUT', true],
    ['a schema failure', reply('schema_enforcement_failed', []), 'INVALID_OUTPUT', true],
    ['an answer that is not JSON', reply('end_turn', [{ type: 'text', text: 'Looks fine' }]), 'INVALID_OUTPUT', true],
    ['a stop it has never seen', reply(null, []), 'INVALID_OUTPUT', true],
    ['a rate limit', Anthropic.APIError.generate(429, {}, 'slow down', new Headers()), 'PROVIDER_ERROR', true],
    ['no connection', new Anthropic.APIConnectionError({ message: 'offline' }), 'PROVIDER_ERROR', true],
    ['a cancelled request', new Anthropic.APIUserAbortError(), 'TIMEOUT', true],
    ['a request the API calls invalid, which is final', Anthropic.APIError.generate(400, {}, 'no', new Headers()), 'PROVIDER_ERROR', false],
    ['a server error', Anthropic.APIError.generate(529, {}, 'overloaded', new Headers()), 'PROVIDER_ERROR', true],
    ['a bad key, which is final', Anthropic.APIError.generate(401, {}, 'no', new Headers()), 'PROVIDER_ERROR', false],
  ])('classifies %s', async (_name, response, kind, retryable) => {
    const { provider } = scripted(response);
    const error = await provider.startSession(request()).next([]).catch((e: unknown) => e as AgentError);
    expect(error).toMatchObject({ name: 'AgentError', kind, retryable });
  });
});
