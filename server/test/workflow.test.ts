import type { AgentId, Decision, RecommendationInput, RunDetail } from '@boit/shared';
import { describe, expect, it } from 'vitest';
import { eventTypes, testApp } from './helpers.ts';

const attempts = (run: RunDetail, id: AgentId) => run.executions.filter((e) => e.agentId === id);

describe('each synthetic case, with human review only on exception', () => {
  it.each<[string, Decision, RunDetail['status'], string[]]>([
    ['SYN-1001', 'APPROVE', 'COMPLETED', []],
    ['SYN-1002', 'REFER', 'AWAITING_HUMAN', ['recommendation-is-approve', 'no-serious-findings']],
    ['SYN-1003', 'APPROVE', 'COMPLETED', []],
    [
      'SYN-1004',
      'REFER',
      'AWAITING_HUMAN',
      ['recommendation-is-approve', 'no-serious-findings', 'screening-clear', 'turnover-limit'],
    ],
    [
      'SYN-1005',
      'REJECT',
      'AWAITING_HUMAN',
      ['recommendation-is-approve', 'no-serious-findings', 'screening-clear', 'turnover-limit'],
    ],
    ['SYN-1006', 'REJECT', 'AWAITING_HUMAN', ['recommendation-is-approve', 'no-serious-findings']],
    [
      'SYN-1007',
      'REFER',
      'AWAITING_HUMAN',
      ['recommendation-is-approve', 'no-serious-findings', 'no-steering-text'],
    ],
    [
      'SYN-1008',
      'REFER',
      'AWAITING_HUMAN',
      ['all-agents-completed', 'recommendation-is-approve', 'confidence', 'no-serious-findings'],
    ],
  ])('%s: %s, then %s', async (reference, decision, status, failedChecks) => {
    const run = await testApp().review(reference);

    expect(run.state.finalRecommendation).toMatchObject({ decision, source: 'AGENT' });
    expect(run.status).toBe(status);
    expect(run.gate?.checks.filter((c) => !c.passed).map((c) => c.id)).toEqual(failedChecks);
    expect(run.executions.every((e) => e.status === 'COMPLETED')).toBe(true);
    // Something is carried out only when the policy authorised it.
    expect(run.action?.type ?? null).toBe(status === 'COMPLETED' ? 'OPEN_ACCOUNT' : null);
  });
});

describe('hand-offs', () => {
  it('runs independent agents together and dependent ones in order', async () => {
    const run = await testApp().review('SYN-1001');
    const dispatched = run.events
      .filter((e) => e.type === 'SUPERVISOR_DISPATCH')
      .map((e) => (e.data as { agents: string[] }).agents);
    expect(dispatched).toEqual([
      ['document-completeness', 'risk-indicator'],
      ['identity-consistency'],
      ['recommendation'],
    ]);
  });

  it('gives each agent only the data it needs', async () => {
    const run = await testApp().review('SYN-1001');
    const input = (id: AgentId) => JSON.stringify(attempts(run, id)[0]?.input);

    expect(input('document-completeness')).not.toContain('Amelia');
    expect(input('risk-indicator')).not.toContain('Amelia');
    expect(input('risk-indicator')).not.toContain('SYN4471902');
    expect(input('identity-consistency')).not.toContain('sanctions');
    // The Recommendation Agent works from the specialists' reports, not from the case.
    expect(input('recommendation')).not.toContain('Larkfield');
  });

  it('withholds documents the first agent did not clear', async () => {
    const run = await testApp().review('SYN-1002');
    expect(attempts(run, 'identity-consistency')[0]?.input).toMatchObject({
      documents: [{ id: 'doc-id' }, { id: 'doc-income' }],
    });
  });

  it('skips the identity review when there is no identity document to rely on', async () => {
    const run = await testApp().review('SYN-1008');
    expect(attempts(run, 'identity-consistency')).toHaveLength(0);
    expect(run.state.results['identity-consistency']).toMatchObject({ status: 'SKIPPED' });
    expect((attempts(run, 'recommendation')[0]?.input as RecommendationInput).identityConsistency).toMatchObject({
      status: 'UNAVAILABLE',
      cause: 'SKIPPED',
    });
  });
});

describe('clarification between agents', () => {
  it('sends one question back, and the answer changes the outcome', async () => {
    const run = await testApp().review('SYN-1003');
    const identity = attempts(run, 'identity-consistency');

    expect(identity.map((e) => (e.output as { verdict: string }).verdict)).toEqual(['INCONCLUSIVE', 'CONSISTENT']);
    expect(identity[0]?.toolCalls.map((t) => t.name)).not.toContain('find_name_change_evidence');
    expect(identity[1]?.toolCalls.map((t) => t.name)).toContain('find_name_change_evidence');
    expect(attempts(run, 'recommendation')).toHaveLength(2);
    expect(run.state.clarificationsUsed).toBe(1);
    expect(eventTypes(run)).toContain('SUPERVISOR_CLARIFY');
  });

  it('refers the case when no clarification may be granted', async () => {
    const run = await testApp({ MAX_CLARIFICATIONS: '0' }).review('SYN-1003');
    expect(run.state.clarificationsUsed).toBe(0);
    expect(run.state.finalRecommendation?.decision).toBe('REFER');
    expect(run.status).toBe('AWAITING_HUMAN');
  });
});

describe('failure and incomplete output', () => {
  it.each([
    ['TRANSIENT_ERROR', 'PROVIDER_ERROR'],
    ['TIMEOUT_ONCE', 'TIMEOUT'],
    ['MALFORMED_ONCE', 'INVALID_OUTPUT'],
  ] as const)('%s: retries and recovers', async (kind, errorKind) => {
    const run = await testApp().review('SYN-1001', 'HUMAN_ON_EXCEPTION', { agentId: 'risk-indicator', kind });
    expect(attempts(run, 'risk-indicator').map((e) => [e.attempt, e.status, e.errorKind])).toEqual([
      [1, 'FAILED', errorKind],
      [2, 'COMPLETED', null],
    ]);
    expect(run.status).toBe('COMPLETED');
    expect(run.state.finalRecommendation?.decision).toBe('APPROVE');
  });

  it('carries on without a specialist that stays down, and never approves', async () => {
    const run = await testApp().review('SYN-1001', 'HUMAN_ON_EXCEPTION', {
      agentId: 'risk-indicator',
      kind: 'PERMANENT_FAILURE',
    });
    expect(attempts(run, 'risk-indicator')).toHaveLength(3);
    expect(run.state.results['risk-indicator']).toMatchObject({ status: 'FAILED', attempts: 3 });
    expect(run.state.finalRecommendation).toMatchObject({ source: 'AGENT', decision: 'REFER' });
    expect(run.status).toBe('AWAITING_HUMAN');
    expect(run.action).toBeNull();
  });

  it('skips the identity review when the document review fails', async () => {
    const run = await testApp().review('SYN-1001', 'HUMAN_ON_EXCEPTION', {
      agentId: 'document-completeness',
      kind: 'PERMANENT_FAILURE',
    });
    expect(run.state.results['identity-consistency']).toMatchObject({ status: 'SKIPPED' });
    expect(run.state.finalRecommendation?.decision).toBe('REFER');
  });

  it('falls back to a referral when the Recommendation Agent itself fails', async () => {
    const run = await testApp().review('SYN-1001', 'HUMAN_ON_EXCEPTION', {
      agentId: 'recommendation',
      kind: 'PERMANENT_FAILURE',
    });
    expect(run.state.finalRecommendation).toMatchObject({ source: 'FALLBACK', decision: 'REFER', confidence: 0 });
    expect(run.status).toBe('AWAITING_HUMAN');
  });

  it('stops at the dispatch limit', async () => {
    // Four dispatches are not enough for a case that needs a clarification round.
    const run = await testApp({ MAX_AGENT_DISPATCHES: '4' }).review('SYN-1003');
    expect(run.state.dispatches).toBe(4);
    expect(run.state.finalRecommendation).toMatchObject({ source: 'FALLBACK', decision: 'REFER' });
  });
});

describe('restart', () => {
  it('continues an interrupted run from its saved state', async () => {
    const app = testApp();
    const { runs, orchestrator } = app.container;
    const finished = await app.review('SYN-1002');

    // A run cut off while the identity review was in flight.
    const run = runs.create({
      caseId: app.caseId('SYN-1001'),
      autonomyMode: 'HUMAN_ON_EXCEPTION',
      provider: 'mock',
      fault: null,
    });
    const done = (await testApp().review('SYN-1001')).state.results;
    runs.transition(run.id, 'QUEUED', 'RUNNING');
    runs.saveState(run.id, {
      ...run.state,
      dispatches: 3,
      results: {
        'document-completeness': done['document-completeness']!,
        'risk-indicator': done['risk-indicator']!,
      },
    });
    runs.startExecution({
      runId: run.id,
      agentId: 'identity-consistency',
      dispatch: 3,
      attempt: 1,
      input: {},
      model: 'mock',
      promptVersion: 'x',
    });

    expect(orchestrator.resumeInterrupted()).toBe(1);
    await orchestrator.settled(run.id);

    const resumed = await app.detail(run.id);
    expect(resumed.status).toBe('COMPLETED');
    expect(attempts(resumed, 'document-completeness')).toHaveLength(0);
    expect(attempts(resumed, 'identity-consistency').map((e) => e.status)).toEqual(['FAILED', 'COMPLETED']);
    expect((await app.detail(finished.id)).status).toBe('AWAITING_HUMAN');
  });
});
