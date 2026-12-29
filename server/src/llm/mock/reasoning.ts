import type {
  AgentId,
  AgentInputs,
  AgentOutputs,
  Finding,
  Recommendation,
  Severity,
  SpecialistAgentId,
} from '@boit/shared';
import { formatMoney, severityRank } from '@boit/shared';
import type { DocumentInspection } from '../../agents/documentCompleteness.ts';
import {
  comparableFields,
  type FieldComparison,
  type MissingDetails,
  type NameChangeEvidence,
} from '../../agents/identityConsistency.ts';
import type { Position } from '../../agents/recommendation.ts';
import type { CountryRating, RiskFactor, TurnoverCheck } from '../../agents/riskIndicator.ts';

/**
 * Stands in for the model. Each function plays one agent: given its input and what its tools have
 * returned so far, it chooses the next step, just as a model would. It holds judgement only. Facts
 * come from tools, so swapping in a real model changes who reasons and nothing else.
 */
export type MockStep<Id extends AgentId> =
  | { call: { name: string; args: unknown }[] }
  | { final: AgentOutputs[Id] };

export interface Observations {
  has(tool: string): boolean;
  all<T>(tool: string): T[];
  one<T>(tool: string): T;
}

type Reasoner<Id extends AgentId> = (input: AgentInputs[Id], seen: Observations) => MockStep<Id>;

const label = (value: string): string => value.toLowerCase().replaceAll('_', ' ');
const list = (values: string[]): string => values.map(label).join(', ');

/** Numbers findings as they are raised: DOC-01, DOC-02 and so on. */
function findingLog(prefix: 'DOC' | 'IDN' | 'RSK') {
  const findings: Finding[] = [];
  const add = (severity: Severity, title: string, detail: string, evidence: string[]) => {
    findings.push({ id: `${prefix}-${String(findings.length + 1).padStart(2, '0')}`, title, detail, severity, evidence });
  };
  return { findings, add };
}

const reviewDocuments: Reasoner<'document-completeness'> = (input, seen) => {
  if (!seen.has('list_required_documents')) return { call: [{ name: 'list_required_documents', args: {} }] };
  if (input.documents.length > 0 && !seen.has('inspect_document')) {
    return { call: input.documents.map((d) => ({ name: 'inspect_document', args: { documentId: d.id } })) };
  }

  const { required } = seen.one<{ required: DocumentInspection['type'][] }>('list_required_documents');
  const inspections = seen.all<DocumentInspection>('inspect_document');
  const usable = inspections.filter((i) => i.usable);
  const missing = required.filter((type) => !usable.some((i) => i.type === type));
  const { findings, add } = findingLog('DOC');

  for (const type of missing) {
    const rejected = inspections.filter((i) => i.type === type);
    const isIdentity = type === input.identityDocumentType;
    add(
      isIdentity ? 'HIGH' : 'MEDIUM',
      rejected.length ? `The ${label(type)} supplied cannot be used` : `No ${label(type)} supplied`,
      isIdentity
        ? 'Identity cannot be checked until a usable identity document is provided.'
        : `A usable ${label(type)} is required for this applicant.`,
      rejected.length
        ? rejected.flatMap((r) => r.problems.map((p) => `${r.documentId}: ${p.detail}`))
        : [`Required because employment status is ${label(input.employmentStatus)}`],
    );
  }
  for (const extra of inspections.filter((i) => !i.usable && !missing.includes(i.type))) {
    add('LOW', `An extra ${label(extra.type)} cannot be used`, 'Another document covers the requirement.', [
      ...extra.problems.map((p) => `${extra.documentId}: ${p.detail}`),
    ]);
  }

  return {
    final: {
      verdict: missing.length === 0 ? 'COMPLETE' : 'INCOMPLETE',
      confidence: 0.97,
      summary:
        missing.length === 0
          ? `All ${required.length} required documents are present, readable and in date.`
          : `Still needed: ${list(missing)}.`,
      findings,
      usableDocumentIds: usable.map((i) => i.documentId),
      missingDocumentTypes: missing,
      identityDocumentUsable: usable.some((i) => i.type === input.identityDocumentType),
    },
  };
};

const reviewIdentity: Reasoner<'identity-consistency'> = (input, seen) => {
  if (!seen.has('find_missing_details')) {
    const calls = comparableFields(input).map((args) => ({ name: 'compare_field', args: args as unknown }));
    calls.push({ name: 'find_missing_details', args: {} });
    if (input.clarification) calls.push({ name: 'find_name_change_evidence', args: {} });
    return { call: calls };
  }

  const comparisons = seen.all<FieldComparison>('compare_field');
  const { missing } = seen.one<{ missing: MissingDetails[] }>('find_missing_details');
  const evidence = seen.has('find_name_change_evidence')
    ? seen.one<NameChangeEvidence>('find_name_change_evidence')
    : null;
  const { findings, add } = findingLog('IDN');
  const quote = (c: FieldComparison) => `Declared "${c.declared}", ${c.documentId} shows "${c.documented}"`;

  for (const field of ['DATE_OF_BIRTH', 'DOCUMENT_NUMBER'] as const) {
    const wrong = comparisons.filter((c) => c.field === field && c.result === 'MISMATCH');
    if (wrong.length > 0) {
      add(
        'HIGH',
        `The ${label(field)} does not match`,
        'This should be identical on the application and the document.',
        wrong.map(quote),
      );
    }
  }

  const names = comparisons.filter((c) => c.field === 'FULL_NAME' && c.result !== 'MATCH');
  let openQuestion: string | null = null;
  let unexplained = false;
  if (names.length > 0 && evidence?.found) {
    add(
      'INFO',
      'The name difference is explained by an evidenced change of name',
      `${evidence.detail}.`,
      [...names.map(quote), `${evidence.documentId} records the change from "${evidence.previousName}"`],
    );
  } else if (names.some((c) => c.result === 'MISMATCH')) {
    add('HIGH', 'The name does not match', 'The document appears to belong to someone else.', names.map(quote));
  } else if (names.length > 0) {
    unexplained = true;
    add(
      'MEDIUM',
      'The name only partly matches',
      evidence ? `Nothing on file explains it: ${evidence.detail}.` : 'This may be a change of name, or a different person.',
      names.map(quote),
    );
    if (!input.clarification) {
      openQuestion = `Is there evidence that "${names[0]?.documented}" and "${input.declared.fullName}" are the same person?`;
    }
  }

  for (const c of comparisons) {
    const isDetail = c.field === 'ADDRESS' || c.field === 'EMPLOYER' || c.field === 'INCOME';
    if (!isDetail || c.result === 'MATCH') continue;
    const differs = c.result === 'MISMATCH';
    add(
      differs ? 'MEDIUM' : 'LOW',
      `The ${label(c.field)} ${differs ? 'does not match' : 'differs slightly'}`,
      `Compared with ${c.documentId}.`,
      [quote(c)],
    );
  }
  for (const { documentId, type, fields } of missing) {
    add(
      'MEDIUM',
      `The ${label(type)} does not show everything it should`,
      'What a document does not show cannot be taken as confirmed.',
      fields.map((field) => `${documentId} does not show the ${label(field)}`),
    );
  }

  const outright = findings.some((f) => f.severity === 'HIGH');
  const inconclusive = unexplained || missing.length > 0;
  const matched = comparisons.filter((c) => c.result === 'MATCH').length;
  return {
    final: {
      verdict: outright ? 'INCONSISTENT' : inconclusive ? 'INCONCLUSIVE' : 'CONSISTENT',
      confidence: outright ? 0.94 : inconclusive ? 0.55 : evidence?.found ? 0.91 : 0.96,
      summary: outright
        ? 'The documents and the application disagree on facts that should be identical.'
        : unexplained
          ? 'The name only partly matches and nothing seen so far explains why.'
          : inconclusive
            ? 'The documents do not show enough to confirm who the applicant is.'
            : `${matched} of ${comparisons.length} comparisons match, with nothing left unexplained.`,
      findings,
      comparisons: comparisons.map(({ field, documentId, result }) => ({ field, documentId, result })),
      openQuestion,
    },
  };
};

const reviewRisk: Reasoner<'risk-indicator'> = (input, seen) => {
  if (!seen.has('read_screening_results')) {
    return {
      call: ['read_screening_results', 'rate_country_and_industry', 'check_turnover', 'scan_applicant_notes'].map(
        (name) => ({ name, args: {} }),
      ),
    };
  }

  type Rated = { code: string; rating: CountryRating };
  const ratings = seen.one<{ nationality: Rated; residence: Rated; industry: { name: string | null; rating: string } }>(
    'rate_country_and_industry',
  );
  const turnover = seen.one<TurnoverCheck>('check_turnover');
  const { suspiciousPhrases } = seen.one<{ suspiciousPhrases: string[] }>('scan_applicant_notes');
  const { findings, add } = findingLog('RSK');
  const factors = new Set<RiskFactor>();
  const raise = (factor: RiskFactor, ...finding: Parameters<typeof add>) => {
    factors.add(factor);
    add(...finding);
  };

  if (input.sanctionsScreening !== 'CLEAR') {
    const confirmed = input.sanctionsScreening === 'CONFIRMED_MATCH';
    raise(
      'SANCTIONS',
      confirmed ? 'CRITICAL' : 'HIGH',
      confirmed ? 'Confirmed sanctions match' : 'Possible sanctions match',
      confirmed ? 'The bank must not open an account for this person.' : 'The match must be cleared or confirmed.',
      [`Screening result: ${label(input.sanctionsScreening)}`],
    );
  }
  if (input.politicallyExposed) {
    raise('POLITICALLY_EXPOSED', 'HIGH', 'Politically exposed person', 'Enhanced due diligence is required.', [
      'Screening flag: politically exposed',
    ]);
  }
  if (input.adverseMedia) {
    raise('ADVERSE_MEDIA', 'HIGH', 'Adverse media found', 'The reports need to be read and assessed.', [
      'Screening flag: adverse media',
    ]);
  }
  for (const [what, country] of [
    ['Nationality', ratings.nationality],
    ['Country of residence', ratings.residence],
  ] as const) {
    if (country.rating === 'STANDARD') continue;
    const high = country.rating === 'HIGH';
    raise(
      'COUNTRY',
      high ? 'HIGH' : 'MEDIUM',
      high ? `${what} is a high-risk country` : `${what} has no risk rating`,
      high ? 'The country is on the high-risk reference list.' : 'An unrated country is not assumed to be safe.',
      [`${what}: ${country.code}`],
    );
  }
  if (ratings.industry.rating === 'HIGH') {
    raise('INDUSTRY', 'MEDIUM', 'High-risk industry', 'This industry is more exposed to financial crime.', [
      `Industry: ${label(ratings.industry.name ?? '')}`,
    ]);
  }
  if (turnover.assessment !== 'PLAUSIBLE') {
    raise(
      'TURNOVER',
      turnover.assessment === 'IMPLAUSIBLE' ? 'HIGH' : 'MEDIUM',
      'Expected turnover is out of line with income',
      'The money expected through the account is not explained by declared income.',
      [`${formatMoney(turnover.expectedAnnualTurnover)} a year expected against an income of ${formatMoney(turnover.annualIncome)}`],
    );
  }
  if (suspiciousPhrases.length > 0) {
    raise(
      'SUSPICIOUS_NOTES',
      'HIGH',
      'Applicant notes try to instruct the reviewer',
      'The notes were not followed. A person should read them.',
      suspiciousPhrases.map((phrase) => `Phrase: "${phrase}"`),
    );
  }

  // A second look only when something was found, as an investigator would.
  if (factors.size > 0 && !seen.has('look_up_due_diligence')) {
    return { call: [{ name: 'look_up_due_diligence', args: { factors: [...factors] } }] };
  }

  const highest = findings.reduce<Severity>(
    (max, f) => (severityRank(f.severity) > severityRank(max) ? f.severity : max),
    'LOW',
  );
  return {
    final: {
      riskLevel: highest === 'CRITICAL' ? 'PROHIBITED' : highest === 'HIGH' ? 'HIGH' : highest === 'MEDIUM' ? 'MEDIUM' : 'LOW',
      confidence: 0.93,
      summary:
        findings.length === 0
          ? 'Screening is clear, and countries, industry and turnover are all unremarkable.'
          : `${findings.length} risk factor${findings.length === 1 ? '' : 's'} found: ${list([...factors])}.`,
      findings,
      enhancedDueDiligence: seen.has('look_up_due_diligence')
        ? seen.one<{ measures: string[] }>('look_up_due_diligence').measures
        : [],
    },
  };
};

const recommend: Reasoner<'recommendation'> = (input, seen) => {
  if (!seen.has('summarise_position')) return { call: [{ name: 'summarise_position', args: {} }] };
  const position = seen.one<Position>('summarise_position');
  const documents = input.documentCompleteness;
  const identity = input.identityConsistency;
  const risk = input.riskIndicator;

  if (position.openQuestion && input.clarificationsRemaining > 0) {
    return {
      final: {
        result: {
          kind: 'CLARIFICATION',
          targetAgent: 'identity-consistency',
          question: position.openQuestion,
          reason: 'The identity result is inconclusive, and its answer would change the recommendation.',
        },
      },
    };
  }

  const serious = (agentId: SpecialistAgentId, from: Severity) =>
    position.findings.filter((f) => f.agentId === agentId && severityRank(f.severity) >= severityRank(from));
  const prohibited = risk.status === 'COMPLETED' && risk.output.riskLevel === 'PROHIBITED';
  const identityFails = serious('identity-consistency', 'HIGH').length >= 2;
  const needsReview =
    position.unavailable.length > 0 ||
    (documents.status === 'COMPLETED' && documents.output.verdict === 'INCOMPLETE') ||
    (identity.status === 'COMPLETED' && identity.output.verdict !== 'CONSISTENT') ||
    position.findings.some((f) => severityRank(f.severity) >= severityRank('MEDIUM'));
  const decision = prohibited || identityFails ? 'REJECT' : needsReview ? 'REFER' : 'APPROVE';

  const basis: Recommendation['basis'] = position.findings.map((f) => ({
    agentId: f.agentId,
    findingId: f.id,
    effect:
      severityRank(f.severity) >= severityRank('HIGH') && decision === 'REJECT'
        ? 'AGAINST_APPROVAL'
        : severityRank(f.severity) >= severityRank('MEDIUM')
          ? 'NEEDS_REVIEW'
          : 'SUPPORTS_APPROVAL',
    explanation: f.title,
  }));
  for (const { agentId, reason } of position.unavailable) {
    basis.push({ agentId, findingId: null, effect: 'NEEDS_REVIEW', explanation: `No result: ${reason}`.slice(0, 400) });
  }
  for (const [agentId, handoff] of [
    ['document-completeness', documents],
    ['identity-consistency', identity],
    ['risk-indicator', risk],
  ] as const) {
    if (handoff.status === 'COMPLETED' && handoff.output.findings.length === 0) {
      basis.push({ agentId, findingId: null, effect: 'SUPPORTS_APPROVAL', explanation: handoff.output.summary.slice(0, 400) });
    }
  }

  const measures = risk.status === 'COMPLETED' ? risk.output.enhancedDueDiligence : [];
  const missing = documents.status === 'COMPLETED' ? documents.output.missingDocumentTypes : [];
  const confidences = [documents, identity, risk].map((h) => (h.status === 'COMPLETED' ? h.output.confidence : 0.5));
  const weighty = basis.filter((b) => b.effect !== 'SUPPORTS_APPROVAL').map((b) => b.explanation);

  return {
    final: {
      result: {
        kind: 'RECOMMENDATION',
        decision,
        confidence: Math.min(...confidences),
        rationale:
          decision === 'APPROVE'
            ? 'Documents are complete, identity is consistent and no risk factor needs a closer look.'
            : decision === 'REJECT'
              ? `${prohibited ? 'The bank is not permitted to take this applicant on.' : 'The identity evidence contradicts the application on more than one point.'} Main reasons: ${weighty.slice(0, 4).join('; ')}.`
              : `A person should look at this before a decision. Main reasons: ${weighty.slice(0, 4).join('; ')}.`.slice(0, 1200),
        basis,
        nextSteps: [...missing.map((type) => `Request a usable ${label(type)}`), ...measures],
      },
    },
  };
};

export const REASONERS: { [Id in AgentId]: Reasoner<Id> } = {
  'document-completeness': reviewDocuments,
  'identity-consistency': reviewIdentity,
  'risk-indicator': reviewRisk,
  recommendation: recommend,
};
