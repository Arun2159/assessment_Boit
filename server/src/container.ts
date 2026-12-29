import { ActionService } from './actions/actionService.ts';
import { AuditLog } from './audit/auditLog.ts';
import type { Config } from './config.ts';
import { CaseRepository } from './db/caseRepository.ts';
import { openDatabase } from './db/database.ts';
import { RunRepository } from './db/runRepository.ts';
import { AnthropicProvider } from './llm/anthropicProvider.ts';
import { MockProvider } from './llm/mock/mockProvider.ts';
import type { LlmProvider } from './llm/provider.ts';
import { AgentRunner } from './runtime/agentRunner.ts';
import { Orchestrator } from './workflow/orchestrator.ts';

/** Wires the application together in one place. Tests pass their own config and provider. */
export function createContainer(config: Config, provider: LlmProvider = createProvider(config)) {
  const db = openDatabase(config.databasePath);
  const cases = new CaseRepository(db);
  const runs = new RunRepository(db);
  const audit = new AuditLog(db);
  const actions = new ActionService(db, runs, cases, audit);
  const runner = new AgentRunner(runs, audit, config.limits);
  const orchestrator = new Orchestrator({ db, config, cases, runs, audit, actions, runner, provider });
  return { config, db, cases, runs, audit, actions, orchestrator, provider };
}

export type Container = ReturnType<typeof createContainer>;

function createProvider(config: Config): LlmProvider {
  return config.llm.provider === 'anthropic'
    ? new AnthropicProvider(config.llm.anthropicModel)
    : new MockProvider(config.llm.mockLatencyMs);
}
