import type { AutonomyMode, CaseSummary, FaultPlan, OnboardingCase, RunDetail } from '@boit/shared';
import request from 'supertest';
import { loadConfig } from '../src/config.ts';
import { type Container, createContainer } from '../src/container.ts';
import { loadSeedCases, seedIfEmpty } from '../src/db/seed.ts';
import { createApp } from '../src/http/app.ts';
import type { LlmProvider } from '../src/llm/provider.ts';

/** A complete application on an in-memory database, with no artificial delays. */
export function testApp(env: Record<string, string> = {}, provider?: LlmProvider) {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    MOCK_LATENCY_MS: '0',
    RETRY_BACKOFF_MS: '0',
    AGENT_TIMEOUT_MS: '200',
    ...env,
  });
  const container: Container = createContainer(config, provider);
  seedIfEmpty(container.cases);
  const http = request(createApp(container));

  const caseId = (reference: string): string => {
    const found = container.cases.list().find((c: CaseSummary) => c.reference === reference);
    if (!found) throw new Error(`No seeded case ${reference}`);
    return found.id;
  };

  const detail = async (runId: string): Promise<RunDetail> =>
    (await http.get(`/api/runs/${runId}`).expect(200)).body as RunDetail;

  /** Starts a review over HTTP and waits until it finishes or needs a person. */
  const review = async (
    reference: string,
    autonomyMode: AutonomyMode = 'HUMAN_ON_EXCEPTION',
    fault: FaultPlan | null = null,
  ): Promise<RunDetail> => {
    const response = await http.post(`/api/cases/${caseId(reference)}/runs`).send({ autonomyMode, fault }).expect(202);
    const { id } = response.body as { id: string };
    await container.orchestrator.settled(id);
    return detail(id);
  };

  return { container, http, caseId, detail, review };
}

export function seedCase(reference: string): OnboardingCase {
  const found = loadSeedCases().find((c) => c.reference === reference);
  if (!found) throw new Error(`No seed ${reference}`);
  return structuredClone(found);
}

export const eventTypes = (run: RunDetail): string[] => run.events.map((e) => e.type);
