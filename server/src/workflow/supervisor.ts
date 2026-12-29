import { AgentId, type FinalRecommendation, type WorkflowState } from '@boit/shared';
import { AGENTS } from '../agents/registry.ts';

export type Directive =
  | { type: 'DISPATCH'; agents: AgentId[]; reason: string }
  | { type: 'SKIP'; agentId: AgentId; reason: string }
  | { type: 'CLARIFY'; question: string; previousOutcome: string; reason: string }
  | { type: 'CONCLUDE'; recommendation: FinalRecommendation; reason: string }
  | { type: 'GATE'; reason: string };

export interface SupervisorLimits {
  maxDispatches: number;
  maxClarifications: number;
}

/**
 * Decides what happens next from the workflow state alone. It has no side effects, so any decision
 * can be replayed from a saved state.
 *
 * It always ends. Each directive either settles an agent, spends one of a fixed number of
 * clarifications, or concludes, and running out of time or dispatches also concludes. There is no
 * way out that lacks a recommendation: if the agents cannot give one, the answer is REFER.
 */
export function decideNext(state: WorkflowState, limits: SupervisorLimits, outOfTime: boolean): Directive {
  if (state.finalRecommendation) {
    return { type: 'GATE', reason: 'A recommendation is ready for the policy gate' };
  }

  const recommendation = state.results.recommendation;
  if (recommendation?.status === 'COMPLETED') {
    const { result } = recommendation.output;
    if (result.kind === 'RECOMMENDATION') {
      const { kind: _kind, ...rest } = result;
      return {
        type: 'CONCLUDE',
        recommendation: { ...rest, source: 'AGENT' },
        reason: `The Recommendation Agent advises ${result.decision}`,
      };
    }
    if (outOfTime) return fallBack(state, 'The workflow ran out of time');
    const identity = state.results['identity-consistency'];
    if (state.clarificationsUsed >= limits.maxClarifications || identity?.status !== 'COMPLETED') {
      return fallBack(state, 'A clarification was requested but none can be granted');
    }
    return {
      type: 'CLARIFY',
      question: result.question,
      previousOutcome: identity.output.summary,
      reason: result.reason,
    };
  }
  if (recommendation?.status === 'FAILED') {
    return fallBack(state, `The Recommendation Agent failed: ${recommendation.error}`);
  }
  if (outOfTime) return fallBack(state, 'The workflow ran out of time');

  const skip = identityReviewToSkip(state);
  if (skip) return skip;

  const ready = AgentId.options.filter(
    (id) => !state.results[id] && AGENTS[id].dependsOn.every((needed) => state.results[needed]),
  );
  if (ready.length === 0) return fallBack(state, 'No agent is able to proceed');
  if (state.dispatches + ready.length > limits.maxDispatches) {
    return fallBack(state, `The limit of ${limits.maxDispatches} agent dispatches was reached`);
  }
  return { type: 'DISPATCH', agents: ready, reason: explainDispatch(ready, state) };
}

/** Identity review is only worth running on evidence the document review has cleared. */
function identityReviewToSkip(state: WorkflowState): Directive | null {
  const documents = state.results['document-completeness'];
  if (state.results['identity-consistency'] || !documents) return null;
  if (documents.status !== 'COMPLETED') {
    return {
      type: 'SKIP',
      agentId: 'identity-consistency',
      reason: 'The document review gave no result, so no document is cleared for use',
    };
  }
  if (!documents.output.identityDocumentUsable) {
    return {
      type: 'SKIP',
      agentId: 'identity-consistency',
      reason: 'There is no usable identity document to check against',
    };
  }
  return null;
}

function explainDispatch(ready: AgentId[], state: WorkflowState): string {
  if (state.clarification && ready.includes('identity-consistency')) return 'Re-running with the question to answer';
  if (ready.includes('recommendation')) return 'Every specialist has reported or been ruled out';
  if (ready.length > 1) return 'These agents do not depend on each other, so they run together';
  return 'Everything this agent depends on is ready';
}

function fallBack(state: WorkflowState, reason: string): Directive {
  const specialists = ['document-completeness', 'identity-consistency', 'risk-indicator'] as const;
  return {
    type: 'CONCLUDE',
    reason: `${reason}. Referring to a person`,
    recommendation: {
      source: 'FALLBACK',
      decision: 'REFER',
      confidence: 0,
      rationale: `${reason}. No automated recommendation is available, so a person must review this case.`,
      basis: specialists.map((agentId) => {
        const result = state.results[agentId];
        return {
          agentId,
          findingId: null,
          effect: 'NEEDS_REVIEW',
          explanation:
            result?.status === 'COMPLETED'
              ? result.output.summary
              : result?.status === 'FAILED'
                ? `Failed: ${result.error}`
                : result?.status === 'SKIPPED'
                  ? `Skipped: ${result.reason}`
                  : 'Did not run',
        };
      }),
      nextSteps: ['Review the case by hand', 'Run the review again once the fault is cleared'],
    },
  };
}
