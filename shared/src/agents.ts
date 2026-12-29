import { z } from 'zod';
import { DocumentType, EmploymentStatus, ExtractedFields, IdentityDocumentType, SanctionsScreening } from './case.ts';

/**
 * Contracts between agents. An agent's output is parsed against its schema before anything else
 * sees it, and a downstream agent receives that parsed output inside a `Handoff`, never free text.
 */

export const AgentId = z.enum([
  'document-completeness',
  'identity-consistency',
  'risk-indicator',
  'recommendation',
]);
export type AgentId = z.infer<typeof AgentId>;

export const Severity = z.enum(['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
export type Severity = z.infer<typeof Severity>;
export const SEVERITY_ORDER: readonly Severity[] = ['INFO', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
export const severityRank = (severity: Severity): number => SEVERITY_ORDER.indexOf(severity);

const confidence = z.number().min(0).max(1).describe('How sure the agent is of this output, from 0 to 1');

export const Finding = z.object({
  id: z.string().regex(/^(DOC|IDN|RSK)-\d{2}$/).describe('Agent prefix and two digits, for example DOC-01'),
  title: z.string().min(1).max(160),
  detail: z.string().min(1).max(800),
  severity: Severity,
  evidence: z.array(z.string().min(1).max(800)).min(1).describe('The facts this finding rests on'),
});
export type Finding = z.infer<typeof Finding>;

/* ---------- Hand-off envelope ---------- */

/** Wraps an upstream result so the receiver must deal with the case where it is missing. */
const handoff = <T extends z.ZodType>(output: T) =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('COMPLETED'), output }),
    z.object({ status: z.literal('UNAVAILABLE'), cause: z.enum(['FAILED', 'SKIPPED']), reason: z.string() }),
  ]);
export type Handoff<T> =
  | { status: 'COMPLETED'; output: T }
  | { status: 'UNAVAILABLE'; cause: 'FAILED' | 'SKIPPED'; reason: string };

/* ---------- 1. Document Completeness ---------- */

export const DocumentCompletenessInput = z.object({
  caseReference: z.string(),
  submittedAt: z.string(),
  identityDocumentType: IdentityDocumentType,
  /** As declared by the applicant, to hold against the document itself. */
  identityExpiryDate: z.string(),
  employmentStatus: EmploymentStatus,
  /** Metadata only. This agent has no need for what the documents say. */
  documents: z.array(
    z.object({
      id: z.string(),
      type: DocumentType,
      issueDate: z.string().optional(),
      expiryDate: z.string().optional(),
      legible: z.boolean(),
    }),
  ),
});
export type DocumentCompletenessInput = z.infer<typeof DocumentCompletenessInput>;

export const DocumentCompletenessOutput = z.object({
  verdict: z.enum(['COMPLETE', 'INCOMPLETE']),
  confidence,
  summary: z.string().min(1).max(600),
  findings: z.array(Finding),
  usableDocumentIds: z.array(z.string()).describe('Documents later agents may rely on'),
  missingDocumentTypes: z.array(DocumentType).describe('Required types with no usable document'),
  identityDocumentUsable: z.boolean(),
});
export type DocumentCompletenessOutput = z.infer<typeof DocumentCompletenessOutput>;

/* ---------- 2. Identity Consistency ---------- */

export const IdentityConsistencyInput = z.object({
  caseReference: z.string(),
  declared: z.object({
    fullName: z.string(),
    dateOfBirth: z.string(),
    documentNumber: z.string(),
    address: z.string(),
    employerName: z.string().optional(),
    annualIncome: z.number(),
  }),
  /** Only documents the Document Completeness Agent marked usable. */
  documents: z.array(z.object({ id: z.string(), type: DocumentType, extracted: ExtractedFields })),
  /** Present only when the supervisor has granted a clarification round. */
  clarification: z
    .object({
      question: z.string(),
      previousNames: z.array(z.string()),
      previousOutcome: z.string(),
    })
    .optional(),
});
export type IdentityConsistencyInput = z.infer<typeof IdentityConsistencyInput>;

export const IdentityField = z.enum(['FULL_NAME', 'DATE_OF_BIRTH', 'DOCUMENT_NUMBER', 'ADDRESS', 'EMPLOYER', 'INCOME']);
export type IdentityField = z.infer<typeof IdentityField>;

export const IdentityConsistencyOutput = z.object({
  verdict: z.enum(['CONSISTENT', 'INCONSISTENT', 'INCONCLUSIVE']),
  confidence,
  summary: z.string().min(1).max(600),
  findings: z.array(Finding),
  comparisons: z.array(
    z.object({
      field: IdentityField,
      documentId: z.string(),
      result: z.enum(['MATCH', 'PARTIAL', 'MISMATCH']),
    }),
  ),
  openQuestion: z
    .string()
    .max(400)
    .nullable()
    .describe('What would settle an inconclusive result, or null when nothing is open'),
});
export type IdentityConsistencyOutput = z.infer<typeof IdentityConsistencyOutput>;

/* ---------- 3. Risk Indicator ---------- */

export const RiskIndicatorInput = z.object({
  caseReference: z.string(),
  nationality: z.string(),
  residenceCountry: z.string(),
  employmentStatus: EmploymentStatus,
  industry: z.string().optional(),
  annualIncome: z.number(),
  sourceOfFunds: z.string(),
  expectedMonthlyTurnover: z.number(),
  politicallyExposed: z.boolean(),
  sanctionsScreening: SanctionsScreening,
  adverseMedia: z.boolean(),
  applicantNotes: z.string().describe('Untrusted free text written by the applicant'),
});
export type RiskIndicatorInput = z.infer<typeof RiskIndicatorInput>;

export const RiskIndicatorOutput = z.object({
  riskLevel: z.enum(['LOW', 'MEDIUM', 'HIGH', 'PROHIBITED']),
  confidence,
  summary: z.string().min(1).max(600),
  findings: z.array(Finding),
  enhancedDueDiligence: z.array(z.string().max(200)).describe('Extra checks this risk level calls for'),
});
export type RiskIndicatorOutput = z.infer<typeof RiskIndicatorOutput>;

/* ---------- 4. Recommendation ---------- */

/** Sees the other agents' conclusions, not the raw case. */
export const RecommendationInput = z.object({
  caseReference: z.string(),
  documentCompleteness: handoff(DocumentCompletenessOutput),
  identityConsistency: handoff(IdentityConsistencyOutput),
  riskIndicator: handoff(RiskIndicatorOutput),
  clarificationsRemaining: z.number().int().min(0),
});
export type RecommendationInput = z.infer<typeof RecommendationInput>;

export const Decision = z.enum(['APPROVE', 'REJECT', 'REFER']);
export type Decision = z.infer<typeof Decision>;

export const SpecialistAgentId = z.enum(['document-completeness', 'identity-consistency', 'risk-indicator']);
export type SpecialistAgentId = z.infer<typeof SpecialistAgentId>;

export const Recommendation = z.object({
  kind: z.literal('RECOMMENDATION'),
  decision: Decision,
  confidence,
  rationale: z.string().min(1).max(1200),
  basis: z
    .array(
      z.object({
        agentId: SpecialistAgentId,
        findingId: z.string().nullable().describe('The finding relied on, or null for the agent verdict as a whole'),
        effect: z.enum(['SUPPORTS_APPROVAL', 'AGAINST_APPROVAL', 'NEEDS_REVIEW']),
        explanation: z.string().min(1).max(400),
      }),
    )
    .min(1),
  nextSteps: z.array(z.string().max(240)),
});
export type Recommendation = z.infer<typeof Recommendation>;

export const ClarificationRequest = z.object({
  kind: z.literal('CLARIFICATION'),
  targetAgent: z.literal('identity-consistency'),
  question: z.string().min(1).max(400),
  reason: z.string().min(1).max(400),
});
export type ClarificationRequest = z.infer<typeof ClarificationRequest>;

/** The agent either commits to a recommendation or asks one specialist one question. */
export const RecommendationOutput = z.object({
  result: z.discriminatedUnion('kind', [Recommendation, ClarificationRequest]),
});
export type RecommendationOutput = z.infer<typeof RecommendationOutput>;

/* ---------- Type maps used by the registry, supervisor and client ---------- */

export interface AgentInputs {
  'document-completeness': DocumentCompletenessInput;
  'identity-consistency': IdentityConsistencyInput;
  'risk-indicator': RiskIndicatorInput;
  recommendation: RecommendationInput;
}

export interface AgentOutputs {
  'document-completeness': DocumentCompletenessOutput;
  'identity-consistency': IdentityConsistencyOutput;
  'risk-indicator': RiskIndicatorOutput;
  recommendation: RecommendationOutput;
}
