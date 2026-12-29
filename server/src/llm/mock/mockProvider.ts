import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentId, AgentInputs } from '@boit/shared';
import type { LlmProvider, LlmSession, ModelStep, SessionRequest, ToolResult } from '../provider.ts';
import { type Observations, REASONERS } from './reasoning.ts';

/** Offline, deterministic provider. Goes through the same tool loop and validation as a real model. */
export class MockProvider implements LlmProvider {
  readonly name = 'mock';
  readonly model = 'mock-reasoner-1';
  private readonly latencyMs: number;

  constructor(latencyMs: number) {
    this.latencyMs = latencyMs;
  }

  startSession(request: SessionRequest): LlmSession {
    const seen: ToolResult[] = [];
    return {
      next: async (results) => {
        seen.push(...results);
        if (this.latencyMs > 0) await sleep(this.latencyMs, undefined, { signal: request.signal });
        return think(request.agentId, request.input, observe(seen));
      },
    };
  }
}

function think<Id extends AgentId>(agentId: Id, input: unknown, seen: Observations): ModelStep {
  const step = REASONERS[agentId](input as AgentInputs[Id], seen);
  if ('final' in step) return { type: 'FINAL', output: step.final };
  return { type: 'TOOL_CALLS', calls: step.call.map((call) => ({ id: randomUUID(), ...call })) };
}

function observe(results: ToolResult[]): Observations {
  const all = <T>(tool: string) => results.filter((r) => r.name === tool && !r.isError).map((r) => r.result as T);
  return {
    has: (tool) => results.some((r) => r.name === tool),
    all,
    one: <T>(tool: string) => {
      const [first] = all<T>(tool);
      if (first === undefined) throw new Error(`No result from ${tool}`);
      return first;
    },
  };
}
