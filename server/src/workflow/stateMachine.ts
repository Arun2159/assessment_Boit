import type { RunStatus } from '@boit/shared';

/** Every legal move of a run. Anything not listed is refused. */
const TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  QUEUED: ['RUNNING', 'FAILED'],
  RUNNING: ['AWAITING_HUMAN', 'COMPLETED', 'FAILED'],
  AWAITING_HUMAN: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: [],
};

export const canTransition = (from: RunStatus, to: RunStatus): boolean => TRANSITIONS[from].includes(to);

export const isTerminal = (status: RunStatus): boolean => TRANSITIONS[status].length === 0;
