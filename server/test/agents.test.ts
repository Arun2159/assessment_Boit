import type {
  AgentId,
  AgentInputs,
  AgentOutputs,
  DocumentCompletenessOutput,
  ExtractedFields,
  IdentityConsistencyInput,
  IdentityConsistencyOutput,
  IdentityField,
  RecommendationInput,
  RecommendationOutput,
  RiskIndicatorOutput,
} from '@boit/shared';
import { describe, expect, it } from 'vitest';
import { documentCompletenessAgent, inspectDocument, requiredDocuments } from '../src/agents/documentCompleteness.ts';
import { compareField, compareText, identityConsistencyAgent } from '../src/agents/identityConsistency.ts';
import { recommendationAgent } from '../src/agents/recommendation.ts';
import { checkTurnover, riskIndicatorAgent } from '../src/agents/riskIndicator.ts';
import type { AgentDefinition } from '../src/agents/types.ts';
import { emptyState } from '../src/db/runRepository.ts';
import type { LlmProvider } from '../src/llm/provider.ts';
import { seedCase, testApp } from './helpers.ts';

const context = (reference: string) => ({ payload: seedCase(reference), state: emptyState(), maxClarifications: 1 });

/** Compares SYN-1001 as declared with one of its documents, after changing what that document says. */
function compareWith(documentId: string, extracted: ExtractedFields, field: IdentityField) {
  const input: IdentityConsistencyInput = {
    caseReference: 'X',
    declared: {
      fullName: 'Amelia Hartwell',
      dateOfBirth: '1991-03-12',
      documentNumber: 'SYN4471902',
      address: '14 Larkfield Terrace, Exampleton, EX1 4AB, GB',
      annualIncome: 46_000,
    },
    documents: [{ id: documentId, type: 'PROOF_OF_ADDRESS', extracted }],
  };
  return compareField(input, field, documentId).result;
}

describe('tools', () => {
  it('asks for documents that fit the applicant', () => {
    expect(requiredDocuments('PASSPORT', 'STUDENT')).toEqual(['PASSPORT', 'PROOF_OF_ADDRESS']);
    expect(requiredDocuments('PASSPORT', 'SELF_EMPLOYED')).toContain('COMPANY_REGISTRATION');
  });

  it('judges document age as of submission', () => {
    const input = documentCompletenessAgent.buildInput(context('SYN-1002'));
    expect(inspectDocument(input, 'doc-address').problems[0]?.code).toBe('OUT_OF_DATE');
    expect(inspectDocument(input, 'doc-id').usable).toBe(true);
  });

  it.each([
    ['Amelia Hartwell', 'HARTWELL, Amélia', 'MATCH'],
    ['Priya Castellan', 'Priya Raman', 'PARTIAL'],
    ['Priya Castellan', 'Jonas Blythe', 'MISMATCH'],
  ])('compares "%s" with "%s" as %s', (a, b, expected) => {
    expect(compareText(a, b, 0.3)).toBe(expected);
  });

  it('weighs turnover against income, including no income', () => {
    expect(checkTurnover(3_200, 46_000).assessment).toBe('PLAUSIBLE');
    expect(checkTurnover(42_000, 112_000).assessment).toBe('IMPLAUSIBLE');
    expect(checkTurnover(5_000, 0).assessment).toBe('IMPLAUSIBLE');
  });

  it.each([
    ['2026-08-18', true], // 90 days before submission
    ['2026-08-17', false],
    ['2026-11-16', true],
    ['2026-11-17', false],
  ])('a proof of address issued on %s counts: %s', (issueDate, usable) => {
    const input = documentCompletenessAgent.buildInput(context('SYN-1001'));
    const proof = input.documents.find((d) => d.id === 'doc-address');
    Object.assign(proof!, { issueDate });
    expect(inspectDocument(input, 'doc-address').usable).toBe(usable);
  });

  it.each([
    ['14 Larkfield Terrace, Exampleton, EX1 4AB, GB', 'MATCH'],
    ['14 LARKFIELD TERRACE, EXAMPLETON EX1 4AB GB', 'MATCH'],
    ['14 Larkfield Terr., Exampleton, EX14AB, GB', 'PARTIAL'],
    ['41 Larkfield Terrace, Exampleton, EX1 4AB, GB', 'MISMATCH'],
    ['14 Larkfield Terrace, Exampleton, EX1 4AC, GB', 'MISMATCH'],
  ])('compares the address with "%s" as %s', (address, expected) => {
    expect(compareWith('doc-address', { address }, 'ADDRESS')).toBe(expected);
  });

  it.each([
    [46_000, 'MATCH'],
    [41_400, 'MATCH'],
    [41_399, 'MISMATCH'],
    [60_000, 'MISMATCH'],
  ])('compares a declared income of 46,000 with %d as %s', (annualIncome, expected) => {
    expect(compareWith('doc-income', { annualIncome }, 'INCOME')).toBe(expected);
  });
});

describe('output checks catch claims that contradict the facts', () => {
  it('rejects a document review that calls an out-of-date document usable', () => {
    const input = documentCompletenessAgent.buildInput(context('SYN-1002'));
    const wrong: DocumentCompletenessOutput = {
      verdict: 'COMPLETE',
      confidence: 1,
      summary: 'All fine',
      findings: [],
      usableDocumentIds: ['doc-id', 'doc-address', 'doc-income'],
      missingDocumentTypes: [],
      identityDocumentUsable: true,
    };
    expect(documentCompletenessAgent.checkOutput(wrong, input).join()).toContain('doc-address was listed as usable');
  });

  it('rejects a recommendation that cites a finding nobody made, or approves with an agent missing', () => {
    const missing = { status: 'UNAVAILABLE', cause: 'FAILED', reason: 'down' } as const;
    const input: RecommendationInput = {
      caseReference: 'X',
      documentCompleteness: missing,
      identityConsistency: missing,
      riskIndicator: missing,
      clarificationsRemaining: 0,
    };
    const output: RecommendationOutput = {
      result: {
        kind: 'RECOMMENDATION',
        decision: 'APPROVE',
        confidence: 1,
        rationale: 'Trust me',
        basis: [{ agentId: 'risk-indicator', findingId: 'RSK-09', effect: 'SUPPORTS_APPROVAL', explanation: 'x' }],
        nextSteps: [],
      },
    };
    const problems = recommendationAgent.checkOutput(output, input).join('\n');
    expect(problems).toContain('RSK-09');
    expect(problems).toContain('APPROVE is not allowed while a specialist is unavailable');
  });
});

describe('agent runtime', () => {
  it('refuses tools outside the allow-list and stops an agent that never answers', async () => {
    const seen: unknown[] = [];
    const stubborn: LlmProvider = {
      name: 'stub',
      model: 'stub',
      startSession: () => ({
        next: async (results) => {
          seen.push(...results);
          return { type: 'TOOL_CALLS', calls: [{ id: '1', name: 'open_account', args: {} }] };
        },
      }),
    };
    const run = await testApp({ AGENT_MAX_ATTEMPTS: '1', AGENT_MAX_TURNS: '3' }, stubborn).review('SYN-1001');

    expect(seen[0]).toMatchObject({ isError: true, result: 'Tool open_account is not available to this agent' });
    expect(run.state.results['risk-indicator']).toMatchObject({ status: 'FAILED', errorKind: 'TOOL_BUDGET_EXCEEDED' });
    expect(run.status).toBe('AWAITING_HUMAN');
    expect(run.action).toBeNull();
  });

  it('tells the model what was wrong before it tries again', async () => {
    const feedback: string[][] = [];
    const sloppy: LlmProvider = {
      name: 'stub',
      model: 'stub',
      startSession: (request) => {
        if (request.agentId === 'risk-indicator') feedback.push(request.feedback);
        return { next: async () => ({ type: 'FINAL', output: { riskLevel: 'LOW' } }) };
      },
    };
    await testApp({ AGENT_MAX_ATTEMPTS: '2' }, sloppy).review('SYN-1001');
    expect(feedback[0]).toEqual([]);
    expect(feedback[1]?.join()).toContain('confidence');
  });
});

/** Takes what an agent really returned for a case, spoils it one way, and expects the matching complaint. */
describe('every rule an output is held to', () => {
  async function complaints<Id extends AgentId>(
    agent: AgentDefinition<Id>,
    reference: string,
    spoil: (output: AgentOutputs[Id], input: AgentInputs[Id]) => void,
  ): Promise<string> {
    const run = await testApp().review(reference);
    const execution = run.executions.find((e) => e.agentId === agent.id);
    const input = agent.inputSchema.parse(execution?.input);
    const output = agent.outputSchema.parse(execution?.output);
    expect(agent.checkOutput(output, input)).toEqual([]);
    spoil(output, input);
    return agent.checkOutput(output, input).join('\n');
  }

  it.each<[string, (o: DocumentCompletenessOutput) => void]>([
    ['doc-ghost, which is not a document in this case', (o) => o.usableDocumentIds.push('doc-ghost')],
    ['missingDocumentTypes should be [PROOF_OF_ADDRESS]', (o) => (o.missingDocumentTypes = [])],
    ['verdict must be COMPLETE exactly when', (o) => (o.verdict = 'COMPLETE')],
    ['identityDocumentUsable does not agree', (o) => (o.identityDocumentUsable = false)],
    ['must start with DOC-', (o) => (o.findings[0]!.id = 'RSK-01')],
    ['used more than once', (o) => o.findings.push(o.findings[0]!)],
  ])('documents: %s', async (complaint, spoil) => {
    expect(await complaints(documentCompletenessAgent, 'SYN-1002', spoil)).toContain(complaint);
  });

  it.each<[string, (o: IdentityConsistencyOutput) => void]>([
    ['The comparison of FULL_NAME with doc-id is missing', (o) => (o.comparisons = o.comparisons.slice(1))],
    ['was reported as MATCH but is MISMATCH', (o) => o.comparisons.forEach((c) => (c.result = 'MATCH'))],
    ['There is no usable document with id doc-ghost', (o) => (o.comparisons[0]!.documentId = 'doc-ghost')],
    ['EMPLOYER cannot be compared using doc-id', (o) => o.comparisons.push({ field: 'EMPLOYER', documentId: 'doc-id', result: 'MATCH' })],
    ['verdict cannot be CONSISTENT while', (o) => (o.verdict = 'CONSISTENT')],
  ])('identity: %s', async (complaint, spoil) => {
    expect(await complaints(identityConsistencyAgent, 'SYN-1006', spoil)).toContain(complaint);
  });

  it.each<[string, string, (o: RiskIndicatorOutput) => void]>([
    ['PROHIBITED exactly when', 'SYN-1005', (o) => (o.riskLevel = 'HIGH')],
    ['PROHIBITED exactly when', 'SYN-1004', (o) => (o.riskLevel = 'PROHIBITED')],
    ['must be at least HIGH', 'SYN-1004', (o) => (o.riskLevel = 'MEDIUM')],
    ['needs at least one finding', 'SYN-1004', (o) => (o.findings = [])],
  ])('risk: %s (%s)', async (complaint, reference, spoil) => {
    expect(await complaints(riskIndicatorAgent, reference, spoil)).toContain(complaint);
  });

  const ask: RecommendationOutput['result'] = { kind: 'CLARIFICATION', targetAgent: 'identity-consistency', question: 'Q', reason: 'R' };
  it.each<[string, string, (o: RecommendationOutput, i: RecommendationInput) => void]>([
    ['APPROVE is not allowed with a HIGH finding', 'SYN-1004', (o) => Object.assign(o.result, { decision: 'APPROVE' })],
    ['APPROVE is not allowed while documents are incomplete', 'SYN-1002', (o) => Object.assign(o.result, { decision: 'APPROVE' })],
    ['No clarification rounds remain', 'SYN-1001', (o, i) => Object.assign(i, { clarificationsRemaining: 0 }) && (o.result = ask)],
    ['Only a completed identity review can be clarified', 'SYN-1008', (o) => (o.result = ask)],
  ])('recommendation: %s', async (complaint, reference, spoil) => {
    expect(await complaints(recommendationAgent, reference, spoil)).toContain(complaint);
  });
});
