import { type AgentDescriptor, AgentId } from '@boit/shared';
import { documentCompletenessAgent } from './documentCompleteness.ts';
import { identityConsistencyAgent } from './identityConsistency.ts';
import { recommendationAgent } from './recommendation.ts';
import { riskIndicatorAgent } from './riskIndicator.ts';
import type { AgentDefinition } from './types.ts';

export const AGENTS: { [Id in AgentId]: AgentDefinition<Id> } = {
  'document-completeness': documentCompletenessAgent,
  'identity-consistency': identityConsistencyAgent,
  'risk-indicator': riskIndicatorAgent,
  recommendation: recommendationAgent,
};

export const describeAgents = (): AgentDescriptor[] =>
  AgentId.options.map((id) => {
    const { name, role, goal, dependsOn, tools } = AGENTS[id];
    return { id, name, role, goal, dependsOn, tools: tools.map((t) => ({ name: t.name, description: t.description })) };
  });
