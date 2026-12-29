import {
  type AgentResult,
  type Finding,
  type Handoff,
  RecommendationInput,
  RecommendationOutput,
  type Severity,
  type SpecialistAgentId,
  severityRank,
} from '@boit/shared';
import { z } from 'zod';
import { type AgentDefinition, defineTool } from './types.ts';

export interface Position {
  unavailable: { agentId: SpecialistAgentId; reason: string }[];
  findings: { agentId: SpecialistAgentId; id: string; severity: Severity; title: string }[];
  highestSeverity: Severity | null;
  openQuestion: string | null;
}

const upstream = (
  input: RecommendationInput,
): { agentId: SpecialistAgentId; handoff: Handoff<{ findings: Finding[] }> }[] => [
  { agentId: 'document-completeness', handoff: input.documentCompleteness },
  { agentId: 'identity-consistency', handoff: input.identityConsistency },
  { agentId: 'risk-indicator', handoff: input.riskIndicator },
];

/** Lines up everything the specialists reported, including who did not report. */
export function summarisePosition(input: RecommendationInput): Position {
  const position: Position = { unavailable: [], findings: [], highestSeverity: null, openQuestion: null };
  for (const { agentId, handoff } of upstream(input)) {
    if (handoff.status === 'UNAVAILABLE') {
      position.unavailable.push({ agentId, reason: handoff.reason });
      continue;
    }
    for (const { id, severity, title } of handoff.output.findings) {
      position.findings.push({ agentId, id, severity, title });
      if (position.highestSeverity === null || severityRank(severity) > severityRank(position.highestSeverity)) {
        position.highestSeverity = severity;
      }
    }
  }
  if (input.identityConsistency.status === 'COMPLETED') {
    position.openQuestion = input.identityConsistency.output.openQuestion;
  }
  return position;
}

/** Verdicts that rule out approval, whatever the findings say. */
function adverseVerdicts(input: RecommendationInput): string[] {
  const { documentCompleteness: documents, identityConsistency: identity, riskIndicator: risk } = input;
  const adverse: string[] = [];
  if (documents.status === 'COMPLETED' && documents.output.verdict !== 'COMPLETE') adverse.push('documents are incomplete');
  if (identity.status === 'COMPLETED' && identity.output.verdict !== 'CONSISTENT') {
    adverse.push(`identity is ${identity.output.verdict}`);
  }
  if (risk.status === 'COMPLETED' && risk.output.riskLevel !== 'LOW') adverse.push(`risk is ${risk.output.riskLevel}`);
  return adverse;
}

function toHandoff<T>(result: { status: 'COMPLETED'; output: T } | AgentResult | undefined): Handoff<T> {
  if (!result) return { status: 'UNAVAILABLE', cause: 'SKIPPED', reason: 'The agent did not run' };
  if (result.status === 'COMPLETED') return { status: 'COMPLETED', output: result.output as T };
  if (result.status === 'SKIPPED') return { status: 'UNAVAILABLE', cause: 'SKIPPED', reason: result.reason };
  return { status: 'UNAVAILABLE', cause: 'FAILED', reason: result.error };
}

export const recommendationAgent: AgentDefinition<'recommendation'> = {
  id: 'recommendation',
  name: 'Recommendation Agent',
  role: 'Weighs the three specialist reports. Never sees the raw case, and cannot act on it.',
  goal: 'Turn the specialist findings into one explained recommendation, or ask for the one answer that is missing.',
  instructions: `Summarise the position first, then weigh it.
If the identity result is inconclusive with an open question and clarificationsRemaining is above 0, return a
CLARIFICATION instead of a recommendation. Otherwise you must return a RECOMMENDATION.
REJECT when risk is PROHIBITED, or when two or more identity findings are HIGH or worse.
REFER when any specialist is unavailable, documents are incomplete, identity is not CONSISTENT, risk is above LOW, or
any finding is MEDIUM or worse.
APPROVE only when none of the above applies.
Every entry in basis must name the specialist and the finding id relied on. Use a null finding id only to cite a
specialist's verdict as a whole. Your recommendation is advice: a policy gate and people decide what happens.`,
  promptVersion: 'recommendation@2',
  dependsOn: ['document-completeness', 'identity-consistency', 'risk-indicator'],
  inputSchema: RecommendationInput,
  outputSchema: RecommendationOutput,
  tools: [
    defineTool({
      name: 'summarise_position',
      description: 'Lists all findings with severities, the specialists that are unavailable, and any open question.',
      args: z.object({}),
      run: (_args, input: RecommendationInput) => summarisePosition(input),
    }),
  ],

  buildInput: ({ payload, state, maxClarifications }) => ({
    caseReference: payload.reference,
    documentCompleteness: toHandoff(state.results['document-completeness']),
    identityConsistency: toHandoff(state.results['identity-consistency']),
    riskIndicator: toHandoff(state.results['risk-indicator']),
    clarificationsRemaining: Math.max(0, maxClarifications - state.clarificationsUsed),
  }),

  checkOutput({ result }, input) {
    if (result.kind === 'CLARIFICATION') {
      if (input.clarificationsRemaining === 0) return ['No clarification rounds remain: return a RECOMMENDATION'];
      if (input.identityConsistency.status !== 'COMPLETED') return ['Only a completed identity review can be clarified'];
      return [];
    }

    const problems: string[] = [];
    const position = summarisePosition(input);
    for (const { agentId, findingId } of result.basis) {
      if (findingId !== null && !position.findings.some((f) => f.agentId === agentId && f.id === findingId)) {
        problems.push(`basis cites ${findingId} from ${agentId}, which that agent did not report`);
      }
    }
    if (result.decision === 'APPROVE') {
      if (position.unavailable.length > 0) problems.push('APPROVE is not allowed while a specialist is unavailable');
      if (position.highestSeverity && severityRank(position.highestSeverity) >= severityRank('MEDIUM')) {
        problems.push(`APPROVE is not allowed with a ${position.highestSeverity} finding`);
      }
      problems.push(...adverseVerdicts(input).map((verdict) => `APPROVE is not allowed while ${verdict}`));
    }
    return problems;
  },
};
