import { z } from 'zod';
import type { AgentId, AgentOutputs, Decision, Recommendation } from './agents.ts';

export const AutonomyMode = z.enum(['HUMAN_APPROVAL_REQUIRED', 'HUMAN_ON_EXCEPTION']);
export type AutonomyMode = z.infer<typeof AutonomyMode>;

/** Lifecycle of one review run. Legal moves are enforced in server/src/workflow/stateMachine.ts. */
export type RunStatus = 'QUEUED' | 'RUNNING' | 'AWAITING_HUMAN' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export type AgentErrorKind =
  | 'PROVIDER_ERROR'
  | 'TIMEOUT'
  | 'INVALID_OUTPUT'
  | 'TOOL_BUDGET_EXCEEDED'
  | 'REFUSED'
  | 'INTERNAL';

export type AgentResult<Id extends AgentId = AgentId> =
  | { status: 'COMPLETED'; output: AgentOutputs[Id]; attempts: number }
  | { status: 'FAILED'; errorKind: AgentErrorKind; error: string; attempts: number }
  | { status: 'SKIPPED'; reason: string };

/** Saved after every supervisor directive, so a run can be picked up again after a restart. */
export interface WorkflowState {
  results: { [Id in AgentId]?: AgentResult<Id> };
  clarification: { question: string; previousOutcome: string } | null;
  clarificationsUsed: number;
  dispatches: number;
  finalRecommendation: FinalRecommendation | null;
}

export interface FinalRecommendation extends Omit<Recommendation, 'kind'> {
  /** AGENT: from the Recommendation Agent. FALLBACK: made by the supervisor because the agent could not. */
  source: 'AGENT' | 'FALLBACK';
}

export interface PolicyCheck {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface PolicyGateResult {
  policyVersion: string;
  result: 'AUTO_AUTHORISED' | 'HUMAN_REQUIRED';
  checks: PolicyCheck[];
  /** Plain reasons a person is needed. Empty when auto-authorised. */
  reasons: string[];
}

export type TerminationReason =
  | 'POLICY_AUTHORISED'
  | 'HUMAN_DECIDED'
  | 'SUPERSEDED'
  | 'ORCHESTRATOR_ERROR';

/** Simulated faults, so failure handling can be seen and tested. */
export const FaultPlan = z.object({
  agentId: z.enum(['document-completeness', 'identity-consistency', 'risk-indicator', 'recommendation']),
  kind: z.enum(['TRANSIENT_ERROR', 'TIMEOUT_ONCE', 'MALFORMED_ONCE', 'PERMANENT_FAILURE']),
});
export type FaultPlan = z.infer<typeof FaultPlan>;

export type ActionType = 'OPEN_ACCOUNT' | 'DECLINE_APPLICATION' | 'ROUTE_TO_MANUAL_REVIEW';

export const ACTION_FOR_DECISION: Record<Decision, ActionType> = {
  APPROVE: 'OPEN_ACCOUNT',
  REJECT: 'DECLINE_APPLICATION',
  REFER: 'ROUTE_TO_MANUAL_REVIEW',
};
