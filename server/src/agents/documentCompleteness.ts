import {
  DocumentCompletenessInput,
  DocumentCompletenessOutput,
  type DocumentType,
  type EmploymentStatus,
} from '@boit/shared';
import { z } from 'zod';
import { checkFindingIds } from './checks.ts';
import { type AgentDefinition, defineTool } from './types.ts';

const MAX_AGE_DAYS = 90;
const DAY_MS = 86_400_000;
const RECENT_ONLY: readonly DocumentType[] = ['PROOF_OF_ADDRESS', 'PROOF_OF_INCOME'];

export interface DocumentInspection {
  documentId: string;
  type: DocumentType;
  usable: boolean;
  problems: { code: 'ILLEGIBLE' | 'EXPIRED' | 'EXPIRY_DIFFERS' | 'OUT_OF_DATE' | 'FUTURE_DATED' | 'UNDATED'; detail: string }[];
}

export function requiredDocuments(
  identityDocumentType: DocumentType,
  employmentStatus: EmploymentStatus,
): DocumentType[] {
  const required: DocumentType[] = [identityDocumentType, 'PROOF_OF_ADDRESS'];
  if (employmentStatus === 'EMPLOYED' || employmentStatus === 'SELF_EMPLOYED') required.push('PROOF_OF_INCOME');
  if (employmentStatus === 'SELF_EMPLOYED') required.push('COMPANY_REGISTRATION');
  return required;
}

/** Dates are judged as of submission, so the same case always gives the same answer. */
export function inspectDocument(input: DocumentCompletenessInput, documentId: string): DocumentInspection {
  const document = input.documents.find((d) => d.id === documentId);
  if (!document) throw new Error(`There is no document with id ${documentId}`);

  const problems: DocumentInspection['problems'] = [];
  if (!document.legible) problems.push({ code: 'ILLEGIBLE', detail: 'The document cannot be read' });
  if (document.expiryDate && document.expiryDate < input.submittedAt) {
    problems.push({ code: 'EXPIRED', detail: `Expired on ${document.expiryDate}` });
  }
  if (document.issueDate && document.issueDate > input.submittedAt) {
    problems.push({ code: 'FUTURE_DATED', detail: `Issued on ${document.issueDate}, after the application was submitted` });
  }
  if (document.type === input.identityDocumentType) {
    if (!document.expiryDate) {
      problems.push({ code: 'UNDATED', detail: 'No expiry date, so it cannot be shown to be valid' });
    } else if (document.expiryDate !== input.identityExpiryDate) {
      problems.push({
        code: 'EXPIRY_DIFFERS',
        detail: `Expires on ${document.expiryDate}, but the applicant declared ${input.identityExpiryDate}`,
      });
    }
  }
  if (RECENT_ONLY.includes(document.type)) {
    if (!document.issueDate) {
      problems.push({ code: 'UNDATED', detail: 'No issue date, so its age cannot be checked' });
    } else {
      const age = Math.floor((Date.parse(input.submittedAt) - Date.parse(document.issueDate)) / DAY_MS);
      if (age > MAX_AGE_DAYS) {
        problems.push({
          code: 'OUT_OF_DATE',
          detail: `Issued ${age} days before submission; the limit is ${MAX_AGE_DAYS}`,
        });
      }
    }
  }
  return { documentId, type: document.type, usable: problems.length === 0, problems };
}

export const documentCompletenessAgent: AgentDefinition<'document-completeness'> = {
  id: 'document-completeness',
  name: 'Document Completeness Agent',
  role: 'Gatekeeper for evidence: decides which documents the other agents may rely on.',
  goal: 'Establish whether every required document is present, readable and in date.',
  instructions: `Find out which documents this applicant must provide, then inspect every document supplied.
Report a finding for each required document that is missing or unusable, and for any other unusable document.
Severity: HIGH when no usable identity document remains, MEDIUM for any other required document, LOW otherwise.
List in usableDocumentIds only documents the inspection reported as usable.
You are not shown what the documents say, so do not comment on whether their contents are true.`,
  promptVersion: 'document-completeness@2',
  dependsOn: [],
  inputSchema: DocumentCompletenessInput,
  outputSchema: DocumentCompletenessOutput,
  tools: [
    defineTool({
      name: 'list_required_documents',
      description: 'Lists the document types this applicant must provide, from identity type and employment status.',
      args: z.object({}),
      run: (_args, input: DocumentCompletenessInput) => ({
        required: requiredDocuments(input.identityDocumentType, input.employmentStatus),
      }),
    }),
    defineTool({
      name: 'inspect_document',
      description: 'Checks one document for legibility, dates and age, and says whether it can be relied on.',
      args: z.object({ documentId: z.string() }),
      run: ({ documentId }, input: DocumentCompletenessInput) => inspectDocument(input, documentId),
    }),
  ],

  buildInput: ({ payload }) => ({
    caseReference: payload.reference,
    submittedAt: payload.submittedAt,
    identityDocumentType: payload.identity.documentType,
    identityExpiryDate: payload.identity.expiryDate,
    employmentStatus: payload.employment.status,
    documents: payload.documents.map(({ id, type, issueDate, expiryDate, legible }) => ({
      id,
      type,
      issueDate,
      expiryDate,
      legible,
    })),
  }),

  checkOutput(output, input) {
    const problems = checkFindingIds(output.findings, 'DOC');
    const actual = new Map(input.documents.map((d) => [d.id, inspectDocument(input, d.id)]));
    const usableTypes = new Set<DocumentType>();
    for (const id of output.usableDocumentIds) {
      const inspection = actual.get(id);
      if (!inspection) problems.push(`usableDocumentIds contains ${id}, which is not a document in this case`);
      else if (!inspection.usable) problems.push(`Document ${id} was listed as usable but failed inspection`);
      else usableTypes.add(inspection.type);
    }

    const missing = requiredDocuments(input.identityDocumentType, input.employmentStatus).filter(
      (type) => !usableTypes.has(type),
    );
    if ([...missing].sort().join() !== [...new Set(output.missingDocumentTypes)].sort().join()) {
      problems.push(`missingDocumentTypes should be [${missing.join(', ')}] given the usable documents listed`);
    }
    if ((output.verdict === 'COMPLETE') !== (missing.length === 0)) {
      problems.push('verdict must be COMPLETE exactly when no required document is missing');
    }
    if (output.identityDocumentUsable !== usableTypes.has(input.identityDocumentType)) {
      problems.push('identityDocumentUsable does not agree with usableDocumentIds');
    }
    return problems;
  },
};
