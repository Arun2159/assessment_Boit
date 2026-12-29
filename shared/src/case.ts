import { z } from 'zod';

/**
 * The onboarding case as submitted. This is the only place its shape is defined: the API validates
 * uploads against it, the client derives its form types from it, and agents receive slices of it.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const isoDate = z.iso.date();
const countryCode = z
  .string()
  .trim()
  .regex(/^[A-Z]{2}$/, 'Use a two-letter ISO country code, for example GB');

export const IdentityDocumentType = z.enum(['PASSPORT', 'NATIONAL_ID', 'DRIVING_LICENCE']);
export type IdentityDocumentType = z.infer<typeof IdentityDocumentType>;

export const DocumentType = z.enum([
  'PASSPORT',
  'NATIONAL_ID',
  'DRIVING_LICENCE',
  'PROOF_OF_ADDRESS',
  'PROOF_OF_INCOME',
  'COMPANY_REGISTRATION',
  'NAME_CHANGE_EVIDENCE',
]);
export type DocumentType = z.infer<typeof DocumentType>;

export const EmploymentStatus = z.enum(['EMPLOYED', 'SELF_EMPLOYED', 'RETIRED', 'STUDENT', 'UNEMPLOYED']);
export type EmploymentStatus = z.infer<typeof EmploymentStatus>;

export const SanctionsScreening = z.enum(['CLEAR', 'POTENTIAL_MATCH', 'CONFIRMED_MATCH']);
export type SanctionsScreening = z.infer<typeof SanctionsScreening>;

/** Text a document reader would have pulled off the page. Always untrusted. */
export const ExtractedFields = z.object({
  fullName: text(120).optional(),
  dateOfBirth: isoDate.optional(),
  documentNumber: text(40).optional(),
  address: text(300).optional(),
  employerName: text(160).optional(),
  annualIncome: z.number().nonnegative().optional(),
  previousName: text(120).optional(),
});
export type ExtractedFields = z.infer<typeof ExtractedFields>;

export const CaseDocument = z.object({
  id: text(40),
  type: DocumentType,
  fileName: text(160),
  issueDate: isoDate.optional(),
  expiryDate: isoDate.optional(),
  legible: z.boolean(),
  extracted: ExtractedFields,
});
export type CaseDocument = z.infer<typeof CaseDocument>;

export const OnboardingCase = z
  .object({
    /** Uploads must declare themselves synthetic. Real customer data has no place in this app. */
    synthetic: z.literal(true, { error: 'Only synthetic cases are accepted: set "synthetic": true' }),
    reference: z
      .string()
      .trim()
      .regex(/^[A-Z0-9][A-Z0-9-]{2,39}$/, 'Use 3 to 40 capital letters, digits or hyphens'),
    submittedAt: isoDate,
    customer: z.object({
      fullName: text(120),
      dateOfBirth: isoDate,
      nationality: countryCode,
      email: z.email(),
      phone: text(40),
      previousNames: z.array(text(120)).max(5).default([]),
    }),
    identity: z.object({
      documentType: IdentityDocumentType,
      documentNumber: text(40),
      issuingCountry: countryCode,
      expiryDate: isoDate,
    }),
    address: z.object({
      line1: text(160),
      line2: text(160).optional(),
      city: text(80),
      postcode: text(20),
      country: countryCode,
    }),
    employment: z.object({
      status: EmploymentStatus,
      employerName: text(160).optional(),
      jobTitle: text(120).optional(),
      industry: text(80).optional(),
      companyRegistrationNumber: text(40).optional(),
      annualIncome: z.number().nonnegative().max(100_000_000),
      sourceOfFunds: text(200),
    }),
    documents: z.array(CaseDocument).max(20),
    riskIndicators: z.object({
      politicallyExposed: z.boolean(),
      sanctionsScreening: SanctionsScreening,
      adverseMedia: z.boolean(),
      expectedMonthlyTurnover: z.number().nonnegative().max(100_000_000),
    }),
    applicantNotes: z.string().trim().max(2000).default(''),
  })
  .superRefine((value, ctx) => {
    const ids = value.documents.map((d) => d.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', path: ['documents'], message: 'Document ids must be unique within a case' });
    }
    if (value.customer.dateOfBirth >= value.submittedAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['customer', 'dateOfBirth'],
        message: 'Date of birth must be before the submission date',
      });
    }
  });
export type OnboardingCase = z.infer<typeof OnboardingCase>;
export type OnboardingCaseInput = z.input<typeof OnboardingCase>;

export const CaseSource = z.enum(['SEED', 'FORM', 'UPLOAD']);
export type CaseSource = z.infer<typeof CaseSource>;

/** Where the case itself stands, as opposed to where one review run stands. */
export type CaseStatus = 'OPEN' | 'APPROVED' | 'REJECTED' | 'REFERRED';

/** All amounts are in pounds. */
export const formatMoney = (value: number): string =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: 0 }).format(value);

export function formatAddress(address: OnboardingCase['address']): string {
  return [address.line1, address.line2, address.city, address.postcode, address.country].filter(Boolean).join(', ');
}
