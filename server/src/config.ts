import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .default(fallback ? 'true' : 'false')
    .transform((value) => value === 'true');
const int = (fallback: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(fallback);

const Env = z.object({
  PORT: int(4100, 1, 65535),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_PATH: z.string().default('./server/data/onboarding.sqlite'),

  LLM_PROVIDER: z.enum(['mock', 'anthropic']).default('mock'),
  ANTHROPIC_MODEL: z.string().default('claude-opus-5-6'),
  MOCK_LATENCY_MS: int(350, 0, 10_000),

  AGENT_TIMEOUT_MS: int(8_000, 50, 600_000),
  AGENT_MAX_ATTEMPTS: int(3, 1, 5),
  AGENT_MAX_TURNS: int(6, 1, 20),
  RETRY_BACKOFF_MS: int(400, 0, 60_000),
  WORKFLOW_DEADLINE_MS: int(120_000, 1_000, 3_600_000),
  MAX_AGENT_DISPATCHES: int(8, 4, 20),
  MAX_CLARIFICATIONS: int(1, 0, 3),

  AUTONOMY_KILL_SWITCH: flag(false),
  AUTO_APPROVE_MIN_CONFIDENCE: z.coerce.number().min(0.5).max(1).default(0.85),
  AUTO_APPROVE_MAX_MONTHLY_TURNOVER: int(10_000, 0, 1_000_000),
  ALLOW_FAULT_INJECTION: flag(true),
});

export interface Config {
  port: number;
  host: string;
  databasePath: string;
  llm: { provider: 'mock' | 'anthropic'; anthropicModel: string; mockLatencyMs: number };
  limits: {
    agentTimeoutMs: number;
    maxAttempts: number;
    maxTurns: number;
    retryBackoffMs: number;
    workflowDeadlineMs: number;
    maxDispatches: number;
    maxClarifications: number;
  };
  autonomy: { killSwitch: boolean; minConfidence: number; maxMonthlyTurnover: number };
  allowFaultInjection: boolean;
}

export function loadConfig(source: Record<string, string | undefined> = process.env): Config {
  // An empty line in .env ("KEY=") means "use the default".
  const set = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && value !== ''));
  const parsed = Env.safeParse(set);
  if (!parsed.success) throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  const env = parsed.data;

  return {
    port: env.PORT,
    host: env.HOST,
    databasePath: env.DATABASE_PATH === ':memory:' ? ':memory:' : resolve(repoRoot, env.DATABASE_PATH),
    llm: {
      provider: env.LLM_PROVIDER,
      anthropicModel: env.ANTHROPIC_MODEL,
      mockLatencyMs: env.MOCK_LATENCY_MS,
    },
    limits: {
      agentTimeoutMs: env.AGENT_TIMEOUT_MS,
      maxAttempts: env.AGENT_MAX_ATTEMPTS,
      maxTurns: env.AGENT_MAX_TURNS,
      retryBackoffMs: env.RETRY_BACKOFF_MS,
      workflowDeadlineMs: env.WORKFLOW_DEADLINE_MS,
      maxDispatches: env.MAX_AGENT_DISPATCHES,
      maxClarifications: env.MAX_CLARIFICATIONS,
    },
    autonomy: {
      killSwitch: env.AUTONOMY_KILL_SWITCH,
      minConfidence: env.AUTO_APPROVE_MIN_CONFIDENCE,
      maxMonthlyTurnover: env.AUTO_APPROVE_MAX_MONTHLY_TURNOVER,
    },
    allowFaultInjection: env.ALLOW_FAULT_INJECTION,
  };
}

/** Reads .env from the repository root when there is one. Real environment variables win. */
export function loadDotEnv(): void {
  const path = resolve(repoRoot, '.env');
  if (existsSync(path)) process.loadEnvFile(path);
}
