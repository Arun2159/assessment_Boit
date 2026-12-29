import type {
  ActionType,
  AgentErrorKind,
  AgentId,
  AutonomyMode,
  CaseStatus,
  Decision,
  FaultPlan,
  RunStatus,
  Severity,
} from '@boit/shared';

export type Tone = 'neutral' | 'info' | 'good' | 'warn' | 'bad';

/** "SELF_EMPLOYED" to "Self employed". */
export const sentence = (value: string): string => {
  const words = value.toLowerCase().replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const AGENT_LABEL: Record<AgentId, string> = {
  'document-completeness': 'Document Completeness',
  'identity-consistency': 'Identity Consistency',
  'risk-indicator': 'Risk Indicator',
  recommendation: 'Recommendation',
};

export const MODE_LABEL: Record<AutonomyMode, { title: string; detail: string }> = {
  HUMAN_APPROVAL_REQUIRED: { title: 'Human approval required', detail: 'A person decides every case.' },
  HUMAN_ON_EXCEPTION: {
    title: 'Human review only on exception',
    detail: 'Clean approvals finish alone. Everything else goes to a person.',
  },
};

export const FAULT_LABEL: Record<FaultPlan['kind'], string> = {
  TRANSIENT_ERROR: 'provider error once',
  TIMEOUT_ONCE: 'no answer once',
  MALFORMED_ONCE: 'incomplete output once',
  PERMANENT_FAILURE: 'stays down',
};

export const DECISION: Record<Decision, { label: string; tone: Tone }> = {
  APPROVE: { label: 'Approve', tone: 'good' },
  REJECT: { label: 'Reject', tone: 'bad' },
  REFER: { label: 'Refer for manual review', tone: 'warn' },
};

export const SEVERITY_TONE: Record<Severity, Tone> = {
  INFO: 'neutral',
  LOW: 'info',
  MEDIUM: 'warn',
  HIGH: 'bad',
  CRITICAL: 'bad',
};

export const CASE_STATUS: Record<CaseStatus, { label: string; tone: Tone }> = {
  OPEN: { label: 'Open', tone: 'neutral' },
  APPROVED: { label: 'Approved', tone: 'good' },
  REJECTED: { label: 'Rejected', tone: 'bad' },
  REFERRED: { label: 'Referred', tone: 'warn' },
};

export const RUN_STATUS: Record<RunStatus, { label: string; tone: Tone }> = {
  QUEUED: { label: 'Queued', tone: 'info' },
  RUNNING: { label: 'Agents working', tone: 'info' },
  AWAITING_HUMAN: { label: 'Waiting for a person', tone: 'warn' },
  COMPLETED: { label: 'Finished', tone: 'good' },
  FAILED: { label: 'Stopped on an error', tone: 'bad' },
  CANCELLED: { label: 'Replaced by a newer review', tone: 'neutral' },
};

export const ACTION_LABEL: Record<ActionType, string> = {
  OPEN_ACCOUNT: 'Account opened',
  DECLINE_APPLICATION: 'Application declined',
  ROUTE_TO_MANUAL_REVIEW: 'Placed in the manual review queue',
};

export const ERROR_LABEL: Record<AgentErrorKind, string> = {
  PROVIDER_ERROR: 'Provider error',
  TIMEOUT: 'Timed out',
  INVALID_OUTPUT: 'Output rejected',
  TOOL_BUDGET_EXCEEDED: 'Too many steps',
  REFUSED: 'Model declined',
  INTERNAL: 'Internal error',
};

export const time = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const percent = (value: number): string => `${Math.round(value * 100)}%`;
