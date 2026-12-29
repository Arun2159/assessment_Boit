import {
  type AgentId,
  type AgentResult,
  type IdentityConsistencyOutput,
  type Recommendation,
  type RunDetail,
  type WorkflowState,
} from '@boit/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { emptyState } from '../src/db/runRepository.ts';
import { decideNext, type Directive } from '../src/workflow/supervisor.ts';
import { testApp } from './helpers.ts';

const limits = { maxDispatches: 8, maxClarifications: 1 };
const failed: AgentResult = { status: 'FAILED', errorKind: 'TIMEOUT', error: 'No answer', attempts: 3 };

let clean: RunDetail['state']['results'];
let question: AgentResult<'recommendation'>;

beforeAll(async () => {
  clean = (await testApp().review('SYN-1001')).state.results;
  question = {
    status: 'COMPLETED',
    attempts: 1,
    output: { result: { kind: 'CLARIFICATION', targetAgent: 'identity-consistency', question: 'Same person?', reason: 'Unclear' } },
  };
});

const state = (results: WorkflowState['results'], rest: Partial<WorkflowState> = {}): WorkflowState => ({
  ...emptyState(),
  ...rest,
  results,
});
const pick = (...ids: AgentId[]): WorkflowState['results'] => Object.fromEntries(ids.map((id) => [id, clean[id]]));
const fallback = { type: 'CONCLUDE', recommendation: { source: 'FALLBACK', decision: 'REFER', confidence: 0 } };

describe('decideNext', () => {
  it('starts with the agents that need nothing', () => {
    expect(decideNext(emptyState(), limits, false)).toMatchObject({
      type: 'DISPATCH',
      agents: ['document-completeness', 'risk-indicator'],
    });
  });

  it('starts identity only once documents are cleared, and recommendation only once all three have reported', () => {
    expect(decideNext(state(pick('document-completeness')), limits, false)).toMatchObject({
      agents: ['identity-consistency', 'risk-indicator'],
    });
    expect(decideNext(state(pick('document-completeness', 'identity-consistency', 'risk-indicator')), limits, false)).toMatchObject({
      agents: ['recommendation'],
    });
  });

  it('skips identity when the document review failed', () => {
    expect(decideNext(state({ 'document-completeness': failed as AgentResult<'document-completeness'> }), limits, false)).toMatchObject({
      type: 'SKIP',
      agentId: 'identity-consistency',
    });
  });

  it('concludes with the advice it was given, then goes to the gate', () => {
    const concluded = decideNext(state(clean), limits, false);
    expect(concluded).toMatchObject({ type: 'CONCLUDE', recommendation: { source: 'AGENT', decision: 'APPROVE' } });
    const { recommendation } = concluded as Extract<Directive, { type: 'CONCLUDE' }>;
    expect(decideNext(state(clean, { finalRecommendation: recommendation }), limits, false).type).toBe('GATE');
  });

  it('grants a clarification once, and only about a completed identity review', () => {
    const asked = { ...clean, recommendation: question };
    expect(decideNext(state(asked), limits, false)).toMatchObject({ type: 'CLARIFY', question: 'Same person?' });
    expect(decideNext(state(asked, { clarificationsUsed: 1 }), limits, false)).toMatchObject(fallback);
    const noIdentity = { ...asked, 'identity-consistency': { status: 'SKIPPED', reason: 'x' } as const };
    expect(decideNext(state(noIdentity), limits, false)).toMatchObject(fallback);
  });

  it('refers to a person when time or dispatches run out, or the last agent fails', () => {
    expect(decideNext(emptyState(), limits, true)).toMatchObject(fallback);
    expect(decideNext(state({ ...clean, recommendation: question }), limits, true)).toMatchObject(fallback);
    expect(decideNext(state(pick('risk-indicator'), { dispatches: 8 }), limits, false)).toMatchObject(fallback);
    expect(decideNext(state({ ...clean, recommendation: failed as AgentResult<'recommendation'> }), limits, false)).toMatchObject(fallback);
  });

  it('changes nothing it is given', () => {
    const before = state(pick('document-completeness'));
    const copy = structuredClone(before);
    decideNext(before, limits, false);
    expect(before).toEqual(copy);
  });
});

/** Every mix of agent behaviour, played to the end. Nothing may loop, and nothing may end without advice. */
describe('termination', () => {
  type Behaviour = 'works' | 'fails' | 'asks';

  function play(behaviour: Record<AgentId, Behaviour>, maxClarifications: number) {
    const current = emptyState();
    for (let step = 1; step <= 30; step += 1) {
      const next = decideNext(current, { maxDispatches: 8, maxClarifications }, false);
      if (next.type === 'GATE') return { steps: step, current };
      if (next.type === 'CONCLUDE') current.finalRecommendation = next.recommendation;
      if (next.type === 'SKIP') Object.assign(current.results, { [next.agentId]: { status: 'SKIPPED', reason: next.reason } });
      if (next.type === 'CLARIFY') {
        current.clarificationsUsed += 1;
        delete current.results['identity-consistency'];
        delete current.results.recommendation;
      }
      if (next.type === 'DISPATCH') {
        for (const id of next.agents) {
          current.dispatches += 1;
          const result = { works: clean[id], fails: failed, asks: question }[behaviour[id]];
          Object.assign(current.results, { [id]: result });
        }
      }
    }
    throw new Error('The workflow never ended');
  }

  const specialist: Behaviour[] = ['works', 'fails'];
  const mixes = specialist.flatMap((documents) =>
    specialist.flatMap((identity) =>
      specialist.flatMap((risk) =>
        (['works', 'fails', 'asks'] as const).flatMap((recommendation) =>
          [0, 1, 3].map((clarifications) => ({ documents, identity, risk, recommendation, clarifications })),
        ),
      ),
    ),
  );

  it.each(mixes)(
    'documents $documents, identity $identity, risk $risk, recommendation $recommendation, $clarifications clarifications',
    ({ documents, identity, risk, recommendation, clarifications }) => {
      const { current } = play(
        { 'document-completeness': documents, 'identity-consistency': identity, 'risk-indicator': risk, recommendation },
        clarifications,
      );
      expect(current.finalRecommendation).not.toBeNull();
      expect(current.dispatches).toBeLessThanOrEqual(8);
      expect(current.clarificationsUsed).toBeLessThanOrEqual(clarifications);
      if (recommendation !== 'works') expect(current.finalRecommendation).toMatchObject({ decision: 'REFER' } satisfies Partial<Recommendation>);
    },
  );
});

it('describes the inconclusive answer it is asking about', async () => {
  const run = await testApp().review('SYN-1003');
  const first = run.executions.find((e) => e.agentId === 'identity-consistency')?.output as IdentityConsistencyOutput;
  expect(run.state.clarification?.previousOutcome).toBe(first.summary);
});
