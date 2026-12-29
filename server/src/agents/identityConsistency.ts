import { IdentityConsistencyInput, IdentityConsistencyOutput, IdentityField, formatAddress } from '@boit/shared';
import { z } from 'zod';
import { checkFindingIds } from './checks.ts';
import { type AgentDefinition, defineTool } from './types.ts';

export type MatchResult = 'MATCH' | 'PARTIAL' | 'MISMATCH';

export interface FieldComparison {
  field: IdentityField;
  documentId: string;
  result: MatchResult;
  declared: string;
  documented: string;
}

const words = (value: string): string[] =>
  value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Compares word by word, so order, case, accents and punctuation do not matter. */
export function compareText(declared: string, documented: string, partialAt: number): MatchResult {
  const a = new Set(words(declared));
  const b = new Set(words(documented));
  if (a.size === 0 || b.size === 0) return 'MISMATCH';
  const shared = [...a].filter((word) => b.has(word)).length;
  const overlap = shared / Math.max(a.size, b.size);
  if (overlap === 1) return 'MATCH';
  return overlap >= partialAt ? 'PARTIAL' : 'MISMATCH';
}

const DECLARED_KEY = {
  FULL_NAME: 'fullName',
  DATE_OF_BIRTH: 'dateOfBirth',
  DOCUMENT_NUMBER: 'documentNumber',
  ADDRESS: 'address',
  EMPLOYER: 'employerName',
} as const satisfies Record<IdentityField, keyof IdentityConsistencyInput['declared']>;

export function compareField(input: IdentityConsistencyInput, field: IdentityField, documentId: string): FieldComparison {
  const document = input.documents.find((d) => d.id === documentId);
  if (!document) throw new Error(`There is no usable document with id ${documentId}`);
  const key = DECLARED_KEY[field];
  const declared = input.declared[key];
  const documented = document.extracted[key];
  if (!declared || !documented) throw new Error(`${field} cannot be compared using ${documentId}: no value on one side`);

  const exactOnly = field === 'DATE_OF_BIRTH' || field === 'DOCUMENT_NUMBER';
  const result = exactOnly
    ? declared.trim().toUpperCase() === documented.trim().toUpperCase()
      ? 'MATCH'
      : 'MISMATCH'
    : compareText(declared, documented, field === 'ADDRESS' ? 0.5 : 0.3);
  return { field, documentId, result, declared, documented };
}

/** The comparisons this input makes possible. */
export function comparableFields(input: IdentityConsistencyInput): { field: IdentityField; documentId: string }[] {
  return input.documents.flatMap((document) =>
    IdentityField.options
      .filter((field) => input.declared[DECLARED_KEY[field]] && document.extracted[DECLARED_KEY[field]])
      .map((field) => ({ field, documentId: document.id })),
  );
}

export interface NameChangeEvidence {
  found: boolean;
  documentId: string | null;
  previousName: string | null;
  detail: string;
}

export function findNameChangeEvidence(input: IdentityConsistencyInput): NameChangeEvidence {
  const evidence = input.documents.find(
    (d) =>
      d.type === 'NAME_CHANGE_EVIDENCE' &&
      d.extracted.fullName &&
      d.extracted.previousName &&
      compareText(input.declared.fullName, d.extracted.fullName, 1) === 'MATCH',
  );
  const previousName = evidence?.extracted.previousName;
  if (!evidence || !previousName) {
    return { found: false, documentId: null, previousName: null, detail: 'No usable name change document' };
  }
  const declaredToo = input.clarification?.previousNames.some((n) => compareText(n, previousName, 1) === 'MATCH');
  return {
    found: true,
    documentId: evidence.id,
    previousName,
    detail: declaredToo
      ? 'The previous name on the document was also declared by the applicant'
      : 'The applicant did not declare this previous name',
  };
}

export const identityConsistencyAgent: AgentDefinition<'identity-consistency'> = {
  id: 'identity-consistency',
  name: 'Identity Consistency Agent',
  role: 'Cross-checks what the applicant declared against documents cleared by the Document Completeness Agent.',
  goal: 'Decide whether the documents describe the same person as the application.',
  instructions: `Compare every declared field with every document that carries it, using compare_field.
Severity: HIGH for a different name, date of birth or document number; MEDIUM for a partly matching name or a
different address; LOW for a partly matching address or employer.
Verdict: INCONSISTENT when a name, date of birth or document number differs outright; INCONCLUSIVE when a name only
partly matches and nothing explains it; otherwise CONSISTENT.
When the verdict is INCONCLUSIVE, put the one question that would settle it in openQuestion. Do not guess the answer.
If the input has a clarification, answer that question: look for name change evidence and revise your view.
Evidenced name changes are reported as an INFO finding and count as consistent.`,
  promptVersion: 'identity-consistency@1',
  dependsOn: ['document-completeness'],
  inputSchema: IdentityConsistencyInput,
  outputSchema: IdentityConsistencyOutput,
  tools: [
    defineTool({
      name: 'compare_field',
      description: 'Compares one declared field with one document. Returns MATCH, PARTIAL or MISMATCH.',
      args: z.object({ field: IdentityField, documentId: z.string() }),
      run: ({ field, documentId }, input: IdentityConsistencyInput) => compareField(input, field, documentId),
    }),
    defineTool({
      name: 'find_name_change_evidence',
      description: 'Looks for a document showing that the applicant changed name. Clarification rounds only.',
      args: z.object({}),
      availableWhen: (input: IdentityConsistencyInput) => input.clarification !== undefined,
      run: (_args, input: IdentityConsistencyInput) => findNameChangeEvidence(input),
    }),
  ],

  buildInput: ({ payload, state }) => {
    const documents = state.results['document-completeness'];
    if (documents?.status !== 'COMPLETED') throw new Error('Identity review needs a completed document review');
    const usable = new Set(documents.output.usableDocumentIds);
    const { clarification } = state;
    return {
      caseReference: payload.reference,
      declared: {
        fullName: payload.customer.fullName,
        dateOfBirth: payload.customer.dateOfBirth,
        documentNumber: payload.identity.documentNumber,
        address: formatAddress(payload.address),
        employerName: payload.employment.employerName,
      },
      // Name change papers are secondary evidence, opened only when a clarification asks for them.
      documents: payload.documents
        .filter((d) => usable.has(d.id) && (clarification !== null || d.type !== 'NAME_CHANGE_EVIDENCE'))
        .map(({ id, type, extracted }) => ({ id, type, extracted })),
      ...(clarification && {
        clarification: { ...clarification, previousNames: payload.customer.previousNames },
      }),
    };
  },

  checkOutput(output, input) {
    const problems = checkFindingIds(output.findings, 'IDN');
    const outright = new Set<IdentityField>();
    const reported = new Set(output.comparisons.map((c) => `${c.field}:${c.documentId}`));

    for (const { field, documentId } of comparableFields(input)) {
      const { result } = compareField(input, field, documentId);
      if (!reported.has(`${field}:${documentId}`)) problems.push(`The comparison of ${field} with ${documentId} is missing`);
      if (result === 'MISMATCH' && field !== 'ADDRESS' && field !== 'EMPLOYER') outright.add(field);
    }
    for (const claim of output.comparisons) {
      try {
        const { result } = compareField(input, claim.field, claim.documentId);
        if (result !== claim.result) {
          problems.push(`${claim.field} against ${claim.documentId} was reported as ${claim.result} but is ${result}`);
        }
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error));
      }
    }
    const explained = input.clarification !== undefined && findNameChangeEvidence(input).found;
    if (explained) outright.delete('FULL_NAME');
    if (outright.size > 0 && output.verdict === 'CONSISTENT') {
      problems.push(`verdict cannot be CONSISTENT while ${[...outright].join(', ')} differs`);
    }
    return problems;
  },
};
