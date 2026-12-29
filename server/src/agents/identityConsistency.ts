import {
  type DocumentType,
  IdentityConsistencyInput,
  IdentityConsistencyOutput,
  IdentityField,
  formatAddress,
  severityRank,
} from '@boit/shared';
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

/** Wording may vary, but a different house number or postcode is a different address. */
function compareAddress(declared: string, documented: string): MatchResult {
  const numbers = (value: string) => words(value).filter((word) => /\d/.test(word)).join('');
  return numbers(declared) === numbers(documented) ? compareText(declared, documented, 0.5) : 'MISMATCH';
}

/** Pay varies a little from month to month, so a document may differ from the declared figure by a tenth. */
const compareIncome = (declared: number, documented: number): MatchResult =>
  Math.abs(declared - documented) <= declared * 0.1 ? 'MATCH' : 'MISMATCH';

const KEY = {
  FULL_NAME: 'fullName',
  DATE_OF_BIRTH: 'dateOfBirth',
  DOCUMENT_NUMBER: 'documentNumber',
  ADDRESS: 'address',
  EMPLOYER: 'employerName',
  INCOME: 'annualIncome',
} as const satisfies Record<IdentityField, keyof IdentityConsistencyInput['declared']>;

type SuppliedDocument = IdentityConsistencyInput['documents'][number];

const PHOTO_ID: IdentityField[] = ['FULL_NAME', 'DATE_OF_BIRTH', 'DOCUMENT_NUMBER'];
/** What a document has to show to count as evidence. A blank passport proves nothing. */
const MUST_SHOW: Partial<Record<DocumentType, IdentityField[]>> = {
  PASSPORT: PHOTO_ID,
  NATIONAL_ID: PHOTO_ID,
  DRIVING_LICENCE: PHOTO_ID,
  PROOF_OF_ADDRESS: ['FULL_NAME', 'ADDRESS'],
  PROOF_OF_INCOME: ['FULL_NAME'],
};

export interface MissingDetails {
  documentId: string;
  type: DocumentType;
  fields: IdentityField[];
}

/** Details a cleared document should carry but does not. Nothing to compare is not the same as a match. */
export const findMissingDetails = (input: IdentityConsistencyInput): MissingDetails[] =>
  input.documents
    .map(({ id, type, extracted }) => ({
      documentId: id,
      type,
      fields: (MUST_SHOW[type] ?? []).filter((field) => extracted[KEY[field]] === undefined),
    }))
    .filter(({ fields }) => fields.length > 0);

export function compareField(input: IdentityConsistencyInput, field: IdentityField, documentId: string): FieldComparison {
  const document = input.documents.find((d) => d.id === documentId);
  if (!document) throw new Error(`There is no usable document with id ${documentId}`);
  if (!isComparable(input, document, field)) {
    throw new Error(`${field} cannot be compared using ${documentId}: no value on one side`);
  }
  const declared = String(input.declared[KEY[field]]);
  const documented = String(document.extracted[KEY[field]]);
  return { field, documentId, result: compareValues(field, declared, documented), declared, documented };
}

function compareValues(field: IdentityField, declared: string, documented: string): MatchResult {
  switch (field) {
    case 'DATE_OF_BIRTH':
    case 'DOCUMENT_NUMBER':
      return declared.trim().toUpperCase() === documented.trim().toUpperCase() ? 'MATCH' : 'MISMATCH';
    case 'ADDRESS':
      return compareAddress(declared, documented);
    case 'INCOME':
      return compareIncome(Number(declared), Number(documented));
    case 'FULL_NAME':
    case 'EMPLOYER':
      return compareText(declared, documented, 0.3);
  }
}

const isComparable = (input: IdentityConsistencyInput, document: SuppliedDocument, field: IdentityField): boolean =>
  input.declared[KEY[field]] !== undefined && document.extracted[KEY[field]] !== undefined;

/** The comparisons this input makes possible. */
export function comparableFields(input: IdentityConsistencyInput): { field: IdentityField; documentId: string }[] {
  return input.documents.flatMap((document) =>
    IdentityField.options
      .filter((field) => isComparable(input, document, field))
      .map((field) => ({ field, documentId: document.id })),
  );
}

export interface NameChangeEvidence {
  found: boolean;
  documentId: string | null;
  previousName: string | null;
  detail: string;
}

/** Evidence counts only if it accounts for every name that differs, and the applicant declared the change. */
export function findNameChangeEvidence(input: IdentityConsistencyInput): NameChangeEvidence {
  const none = (detail: string): NameChangeEvidence => ({ found: false, documentId: null, previousName: null, detail });
  const { fullName } = input.declared;
  const sameName = (a: string, b: string) => compareText(a, b, 1) === 'MATCH';

  const evidence = input.documents.find(
    (d) => d.type === 'NAME_CHANGE_EVIDENCE' && d.extracted.fullName && sameName(fullName, d.extracted.fullName),
  );
  const previousName = evidence?.extracted.previousName;
  if (!evidence || !previousName) return none('No usable name change document');

  const change = `${evidence.id} records a change from "${previousName}"`;
  const other = input.documents
    .map((d) => d.extracted.fullName)
    .find((name) => name !== undefined && !sameName(fullName, name) && !sameName(previousName, name));
  if (other) return none(`${change}, which does not account for "${other}"`);
  if (!input.clarification?.previousNames.some((name) => sameName(name, previousName))) {
    return none(`${change}, a name the applicant did not declare`);
  }
  return {
    found: true,
    documentId: evidence.id,
    previousName,
    detail: 'The previous name on the document was also declared by the applicant',
  };
}

export const identityConsistencyAgent: AgentDefinition<'identity-consistency'> = {
  id: 'identity-consistency',
  name: 'Identity Consistency Agent',
  role: 'Cross-checks what the applicant declared against documents cleared by the Document Completeness Agent.',
  goal: 'Decide whether the documents describe the same person as the application.',
  instructions: `Compare every declared field with every document that carries it, using compare_field. Then use
find_missing_details to see what the documents fail to show.
Severity: HIGH for a different name, date of birth or document number; MEDIUM for a partly matching name, a different
address, employer or income, or a document that lacks a detail it should show; LOW for a partly matching address or
employer.
Verdict: INCONSISTENT when a name, date of birth or document number differs outright; INCONCLUSIVE when a name only
partly matches and nothing explains it, or when a detail is missing; otherwise CONSISTENT.
When a name only partly matches, put the one question that would settle it in openQuestion. Do not guess the answer.
If the input has a clarification, answer that question: look for name change evidence and revise your view.
Evidenced name changes are reported as an INFO finding and count as consistent.`,
  promptVersion: 'identity-consistency@2',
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
      name: 'find_missing_details',
      description: 'Lists details that a cleared document should show but does not.',
      args: z.object({}),
      run: (_args, input: IdentityConsistencyInput) => ({ missing: findMissingDetails(input) }),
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
        annualIncome: payload.employment.annualIncome,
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
    const reported = new Set(output.comparisons.map((c) => `${c.field}:${c.documentId}`));
    const doubts = new Set<string>();
    const differences = new Set<string>();
    const nameExplained = input.clarification !== undefined && findNameChangeEvidence(input).found;

    for (const { field, documentId } of comparableFields(input)) {
      const { result } = compareField(input, field, documentId);
      if (!reported.has(`${field}:${documentId}`)) problems.push(`The comparison of ${field} with ${documentId} is missing`);
      if (result === 'MATCH') continue;
      if (field === 'FULL_NAME') {
        if (!nameExplained) doubts.add(`${field} differs`);
      } else if (field === 'DATE_OF_BIRTH' || field === 'DOCUMENT_NUMBER') {
        doubts.add(`${field} differs`);
      } else if (result === 'MISMATCH') {
        differences.add(field);
      }
    }
    for (const { documentId, fields } of findMissingDetails(input)) {
      doubts.add(`${documentId} does not show ${fields.join(' or ')}`);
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
    if (doubts.size > 0 && output.verdict === 'CONSISTENT') {
      problems.push(`verdict cannot be CONSISTENT while ${[...doubts].join(' and ')}`);
    }
    const flagged = output.findings.some((f) => severityRank(f.severity) >= severityRank('MEDIUM'));
    if (differences.size > 0 && !flagged) {
      problems.push(`A different ${[...differences].join(' and ')} needs a finding of MEDIUM or worse`);
    }
    return problems;
  },
};
