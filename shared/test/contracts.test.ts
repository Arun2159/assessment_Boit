import { describe, expect, it } from 'vitest';
import {
  DecisionRequest,
  Finding,
  formatAddress,
  formatMoney,
  OnboardingCase,
  type OnboardingCaseInput,
  RecommendationInput,
  RecommendationOutput,
  StartRunRequest,
} from '../src/index.ts';

const valid = (): OnboardingCaseInput => ({
  synthetic: true,
  reference: 'TEST-1',
  submittedAt: '2026-11-16',
  customer: {
    fullName: 'Test Person',
    dateOfBirth: '1990-01-01',
    nationality: 'GB',
    email: 'test@example.com',
    phone: '07700 900000',
  },
  identity: { documentType: 'PASSPORT', documentNumber: 'SYN1', issuingCountry: 'GB', expiryDate: '2030-01-01' },
  address: { line1: '1 Test Street', city: 'Testbury', postcode: 'TB1 1AA', country: 'GB' },
  employment: { status: 'EMPLOYED', annualIncome: 30_000, sourceOfFunds: 'Salary' },
  documents: [{ id: 'a', type: 'PASSPORT', fileName: 'a.pdf', legible: true, extracted: {} }],
  riskIndicators: { politicallyExposed: false, sanctionsScreening: 'CLEAR', adverseMedia: false, expectedMonthlyTurnover: 0 },
});

describe('case contract', () => {
  it('accepts a case, trims text and fills in what was left out', () => {
    const input = valid();
    input.customer.fullName = '  Test Person ';
    expect(OnboardingCase.parse(input)).toMatchObject({
      applicantNotes: '',
      customer: { fullName: 'Test Person', previousNames: [] },
    });
  });

  it.each<[string, string, (c: OnboardingCaseInput) => void]>([
    ['is not marked synthetic', 'synthetic', (c) => Object.assign(c, { synthetic: false })],
    ['has a reference in lower case', 'reference', (c) => (c.reference = 'test-1')],
    ['has a date that does not exist', 'submittedAt', (c) => (c.submittedAt = '2026-02-30')],
    ['has a birth date after submission', 'customer.dateOfBirth', (c) => (c.customer.dateOfBirth = '2027-01-01')],
    ['has a blank name', 'customer.fullName', (c) => (c.customer.fullName = '   ')],
    ['has a bad email', 'customer.email', (c) => (c.customer.email = 'nope')],
    ['names a country in full', 'address.country', (c) => (c.address.country = 'Britain')],
    ['has negative income', 'employment.annualIncome', (c) => (c.employment.annualIncome = -1)],
    ['has income as text', 'employment.annualIncome', (c) => Object.assign(c.employment, { annualIncome: '30000' })],
    ['has an unknown screening result', 'riskIndicators.sanctionsScreening', (c) => Object.assign(c.riskIndicators, { sanctionsScreening: 'MAYBE' })],
    ['has an unknown document type', 'documents.0.type', (c) => Object.assign(c.documents[0]!, { type: 'SELFIE' })],
    ['repeats a document id', 'documents', (c) => c.documents.push(c.documents[0]!)],
    ['has more than 20 documents', 'documents', (c) => (c.documents = Array.from({ length: 21 }, (_, i) => ({ ...c.documents[0]!, id: `d${i}` })))],
    ['has notes over 2,000 characters', 'applicantNotes', (c) => (c.applicantNotes = 'x'.repeat(2_001))],
  ])('refuses a case that %s', (_name, path, change) => {
    const input = valid();
    change(input);
    const result = OnboardingCase.safeParse(input);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual([path]);
  });
});

describe('agent contracts', () => {
  const finding = { id: 'DOC-01', title: 'T', detail: 'D', severity: 'LOW', evidence: ['E'] };

  it('needs evidence behind every finding, and an id that names its agent', () => {
    expect(Finding.safeParse(finding).success).toBe(true);
    expect(Finding.safeParse({ ...finding, evidence: [] }).success).toBe(false);
    expect(Finding.safeParse({ ...finding, id: 'ABC-1' }).success).toBe(false);
  });

  it('makes a missing upstream result explicit', () => {
    const gone = { status: 'UNAVAILABLE', cause: 'FAILED', reason: 'Timed out' };
    const input = { caseReference: 'X', documentCompleteness: gone, identityConsistency: gone, riskIndicator: gone, clarificationsRemaining: 0 };
    expect(RecommendationInput.safeParse(input).success).toBe(true);
    expect(RecommendationInput.safeParse({ ...input, riskIndicator: undefined }).success).toBe(false);
    expect(RecommendationInput.safeParse({ ...input, riskIndicator: { status: 'COMPLETED' } }).success).toBe(false);
  });

  it('accepts only the three outcomes, each with a basis and a confidence from 0 to 1', () => {
    const basis = [{ agentId: 'risk-indicator', findingId: null, effect: 'SUPPORTS_APPROVAL', explanation: 'Low risk' }];
    const result = { kind: 'RECOMMENDATION', decision: 'APPROVE', confidence: 0.9, rationale: 'R', basis, nextSteps: [] };
    const ok = (change: object) => RecommendationOutput.safeParse({ result: { ...result, ...change } }).success;
    expect(['APPROVE', 'REJECT', 'REFER'].every((decision) => ok({ decision }))).toBe(true);
    expect(ok({ decision: 'MAYBE' })).toBe(false);
    expect(ok({ basis: [] })).toBe(false);
    expect(ok({ confidence: 1.2 })).toBe(false);
  });
});

describe('request contracts', () => {
  it('has no default autonomy mode: the caller must choose', () => {
    expect(StartRunRequest.safeParse({}).success).toBe(false);
    expect(StartRunRequest.parse({ autonomyMode: 'HUMAN_ON_EXCEPTION' })).toEqual({ autonomyMode: 'HUMAN_ON_EXCEPTION', fault: null });
  });

  it('needs a named reviewer on every decision', () => {
    expect(DecisionRequest.safeParse({ decision: 'APPROVE', reviewer: '  a ' }).success).toBe(false);
    expect(DecisionRequest.parse({ decision: 'APPROVE', reviewer: ' Al ' })).toMatchObject({ reviewer: 'Al', comment: '' });
  });
});

describe('formatting', () => {
  it('writes money in pounds and leaves out empty address lines', () => {
    expect(formatMoney(12_345.6)).toBe('£12,346');
    expect(formatAddress(OnboardingCase.parse(valid()).address)).toBe('1 Test Street, Testbury, TB1 1AA, GB');
  });
});
