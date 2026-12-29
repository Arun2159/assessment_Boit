import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';

describe('configuration', () => {
  it('runs with nothing set: offline, on this machine only, with automation limits in place', () => {
    expect(loadConfig({})).toMatchObject({
      host: '127.0.0.1',
      llm: { provider: 'mock' },
      autonomy: { killSwitch: false, minConfidence: 0.85, maxMonthlyTurnover: 10_000 },
    });
  });

  it('treats an empty line in .env as not set', () => {
    expect(loadConfig({ PORT: '', LLM_PROVIDER: '' })).toMatchObject({ port: 4100, llm: { provider: 'mock' } });
  });

  it('gives a real model longer to answer, unless told otherwise', () => {
    expect(loadConfig({ LLM_PROVIDER: 'anthropic' }).limits.agentTimeoutMs).toBe(90_000);
    expect(loadConfig({ LLM_PROVIDER: 'anthropic', AGENT_TIMEOUT_MS: '5000' }).limits.agentTimeoutMs).toBe(5_000);
  });

  // A mistyped safety setting must stop the server, not be ignored.
  it.each([
    ['AUTONOMY_KILL_SWITCH', 'yes'],
    ['AUTO_APPROVE_MIN_CONFIDENCE', '0.1'],
    ['AUTO_APPROVE_MAX_MONTHLY_TURNOVER', '-5'],
    ['LLM_PROVIDER', 'gpt'],
    ['AGENT_MAX_ATTEMPTS', 'lots'],
  ])('refuses to start with %s=%s', (key, value) => {
    expect(() => loadConfig({ [key]: value })).toThrow(new RegExp(`Invalid configuration[^]*${key}`));
  });
});
