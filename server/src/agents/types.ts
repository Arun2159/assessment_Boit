import type { AgentId, AgentInputs, AgentOutputs, OnboardingCase, WorkflowState } from '@boit/shared';
import type { z } from 'zod';

/** A deterministic fact-finder an agent may call. It sees only that agent's own input. */
export interface AgentTool<Input> {
  name: string;
  description: string;
  args: z.ZodType;
  /** Leaves the tool out of the agent's reach when false. Defaults to always available. */
  availableWhen?: (input: Input) => boolean;
  run(args: unknown, input: Input): unknown;
}

/** Builds a tool whose `run` gets parsed, typed arguments. */
export function defineTool<Input, Args extends z.ZodType>(tool: {
  name: string;
  description: string;
  args: Args;
  availableWhen?: (input: Input) => boolean;
  run(args: z.output<Args>, input: Input): unknown;
}): AgentTool<Input> {
  return { ...tool, run: (args, input) => tool.run(tool.args.parse(args), input) };
}

export interface CaseContext {
  payload: OnboardingCase;
  state: WorkflowState;
  maxClarifications: number;
}

export interface AgentDefinition<Id extends AgentId> {
  id: Id;
  name: string;
  /** Its place in the workflow, in one line. */
  role: string;
  /** What it is trying to achieve. */
  goal: string;
  /** Instructions for the model. Bump `promptVersion` with any change: it is stored with each attempt. */
  instructions: string;
  promptVersion: string;
  /** Agents that must have a result before this one can start. */
  dependsOn: AgentId[];
  inputSchema: z.ZodType<AgentInputs[Id]>;
  outputSchema: z.ZodType<AgentOutputs[Id]>;
  tools: AgentTool<AgentInputs[Id]>[];
  /** Picks out the only data this agent is given. */
  buildInput(context: CaseContext): AgentInputs[Id];
  /**
   * Rules a schema cannot express: ids that must exist, claims that must agree with the facts.
   * Returns problems in words the model can act on. Any problem rejects the output.
   */
  checkOutput(output: AgentOutputs[Id], input: AgentInputs[Id]): string[];
}
