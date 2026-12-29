import type { AgentErrorKind, AgentId } from '@boit/shared';
import type { z } from 'zod';

/**
 * The seam between agents and whatever does their thinking. An agent attempt is a session: the
 * runtime asks for the next step, runs any tools itself, and hands the results back.
 */
export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  startSession(request: SessionRequest): LlmSession;
}

export interface SessionRequest {
  agentId: AgentId;
  attempt: number;
  system: string;
  input: unknown;
  /** Only the tools this agent may use right now. */
  tools: { name: string; description: string; args: z.ZodType }[];
  outputSchema: z.ZodType;
  /** Why the previous attempt's output was rejected, if it was. */
  feedback: string[];
  signal: AbortSignal;
}

export interface LlmSession {
  next(results: ToolResult[]): Promise<ModelStep>;
}

export interface ToolRequest {
  id: string;
  name: string;
  args: unknown;
}

export interface ToolResult {
  id: string;
  name: string;
  args: unknown;
  result: unknown;
  isError: boolean;
}

export type ModelStep = (
  | { type: 'TOOL_CALLS'; calls: ToolRequest[] }
  /** Not yet validated. The runtime decides whether it is acceptable. */
  | { type: 'FINAL'; output: unknown }
) & { usage?: { inputTokens: number; outputTokens: number }; model?: string };

/** A failure with enough information for the runtime to decide whether to try again. */
export class AgentError extends Error {
  readonly kind: AgentErrorKind;
  readonly retryable: boolean;

  constructor(kind: AgentErrorKind, message: string, retryable = true) {
    super(message);
    this.name = 'AgentError';
    this.kind = kind;
    this.retryable = retryable;
  }
}
