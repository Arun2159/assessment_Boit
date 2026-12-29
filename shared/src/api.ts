import { z } from 'zod';
import type { AgentId } from './agents.ts';
import { Decision } from './agents.ts';
import type { CaseSource, CaseStatus, OnboardingCase } from './case.ts';
import type {
  ActionType,
  AgentErrorKind,
  PolicyGateResult,
  RunStatus,
  TerminationReason,
  WorkflowState,
} from './workflow.ts';
import { AutonomyMode, FaultPlan } from './workflow.ts';

/* ---------- Requests ---------- */

export const StartRunRequest = z.object({
  autonomyMode: AutonomyMode,
  fault: FaultPlan.nullable().default(null),
});
export type StartRunRequest = z.input<typeof StartRunRequest>;

export const DecisionRequest = z.object({
  decision: Decision,
  reviewer: z.string().trim().min(2, 'Enter the reviewer name').max(80),
  comment: z.string().trim().max(1000).default(''),
});
export type DecisionRequest = z.input<typeof DecisionRequest>;
export type ParsedDecision = z.output<typeof DecisionRequest>;

/* ---------- Responses ---------- */

export interface CaseSummary {
  id: string;
  reference: string;
  applicantName: string;
  source: CaseSource;
  status: CaseStatus;
  latestRunStatus: RunStatus | null;
  createdAt: string;
}

export interface CaseDetail extends CaseSummary {
  payload: OnboardingCase;
  runs: RunSummary[];
}

export interface RunSummary {
  id: string;
  caseId: string;
  autonomyMode: AutonomyMode;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
}

export interface ToolCallRecord {
  name: string;
  args: unknown;
  result: unknown;
  isError: boolean;
}

export interface AgentExecution {
  id: string;
  agentId: AgentId;
  dispatch: number;
  attempt: number;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  input: unknown;
  output: unknown;
  toolCalls: ToolCallRecord[];
  errorKind: AgentErrorKind | null;
  error: string | null;
  model: string;
  promptVersion: string;
  inputTokens: number;
  outputTokens: number;
  startedAt: string;
  durationMs: number | null;
}

export interface AuditEvent {
  runSeq: number;
  at: string;
  actorType: 'SUPERVISOR' | 'AGENT' | 'POLICY' | 'HUMAN' | 'ACTION' | 'SYSTEM';
  actor: string;
  type: string;
  message: string;
  data: unknown;
  prevHash: string;
  hash: string;
}

export interface HumanDecision {
  decision: Decision;
  reviewer: string;
  comment: string;
  agreesWithAi: boolean;
  createdAt: string;
}

export interface ExecutedAction {
  id: string;
  type: ActionType;
  authorisedBy: 'HUMAN' | 'POLICY';
  authorisationRef: string;
  detail: string;
  createdAt: string;
}

export interface RunDetail extends RunSummary {
  state: WorkflowState;
  gate: PolicyGateResult | null;
  terminationReason: TerminationReason | null;
  provider: string;
  fault: FaultPlan | null;
  executions: AgentExecution[];
  events: AuditEvent[];
  decision: HumanDecision | null;
  action: ExecutedAction | null;
}

export interface AgentDescriptor {
  id: AgentId;
  name: string;
  role: string;
  goal: string;
  dependsOn: AgentId[];
  tools: { name: string; description: string }[];
}

export interface MetaResponse {
  provider: string;
  model: string;
  policyVersion: string;
  killSwitch: boolean;
  faultInjectionAllowed: boolean;
  agents: AgentDescriptor[];
}

/** Evidence for deciding whether more autonomy is justified. */
export interface AutonomyMetrics {
  runs: number;
  finished: number;
  autoAuthorised: number;
  humanDecisions: number;
  humanAgreed: number;
  agreementRate: number | null;
  /** Runs that met every auto-approval check except the mode, and that a person then approved or did not. */
  shadowEligible: number;
  shadowAgreed: number;
}

export interface AuditVerification {
  valid: boolean;
  events: number;
  firstBrokenSeq: number | null;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}
