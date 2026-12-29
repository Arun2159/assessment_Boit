import {
  type CaseSummary,
  DocumentType,
  EmploymentStatus,
  IdentityDocumentType,
  OnboardingCase,
  SanctionsScreening,
} from '@boit/shared';
import { type ChangeEvent, type ReactNode, useEffect, useState } from 'react';
import { ApiError, api, messageOf } from '../api.ts';
import { sentence } from '../labels.ts';
import { Notice } from './ui.tsx';

/** The form works on a loose copy of the case. The shared schema decides whether it is valid. */
type Draft = { [key: string]: unknown };
type Problems = Record<string, string>;
const isDraft = (value: unknown): value is Draft => value !== null && typeof value === 'object' && !Array.isArray(value);

const EXTRACTED_TYPE: Record<string, FieldOptions> = { dateOfBirth: { type: 'date' }, annualIncome: { type: 'number' } };

const EXTRACTED: Record<DocumentType, [key: string, label: string][]> = (() => {
  const name: [string, string] = ['fullName', 'Name on document'];
  const photoId: [string, string][] = [name, ['dateOfBirth', 'Date of birth on document'], ['documentNumber', 'Document number']];
  return {
    PASSPORT: photoId,
    NATIONAL_ID: photoId,
    DRIVING_LICENCE: photoId,
    PROOF_OF_ADDRESS: [name, ['address', 'Address on document']],
    PROOF_OF_INCOME: [name, ['employerName', 'Employer on document'], ['annualIncome', 'Annual income on document']],
    COMPANY_REGISTRATION: [['employerName', 'Company on document']],
    NAME_CHANGE_EVIDENCE: [
      ['fullName', 'New name'],
      ['previousName', 'Previous name'],
    ],
  };
})();

const newReference = () => `NEW-${Math.floor(1000 + Math.random() * 9000)}`;
const today = () => new Date().toISOString().slice(0, 10);
let documentCount = 0;
const newDocument = (type: DocumentType): Draft => ({
  id: `doc-${Date.now().toString(36)}-${++documentCount}`,
  type,
  fileName: '',
  issueDate: '',
  expiryDate: '',
  legible: true,
  extracted: {},
});

const blank = (): Draft => ({
  synthetic: true,
  reference: newReference(),
  submittedAt: today(),
  customer: { nationality: 'GB', previousNames: [] },
  identity: { documentType: 'PASSPORT', issuingCountry: 'GB' },
  address: { country: 'GB' },
  employment: { status: 'EMPLOYED' },
  documents: [newDocument('PASSPORT'), newDocument('PROOF_OF_ADDRESS'), newDocument('PROOF_OF_INCOME')],
  riskIndicators: { politicallyExposed: false, sanctionsScreening: 'CLEAR', adverseMedia: false },
  applicantNotes: '',
});

function read(draft: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((at, key) => (at as Draft | undefined)?.[key], draft);
}

function write(draft: Draft, path: string, value: unknown): Draft {
  const next = structuredClone(draft);
  const keys = path.split('.');
  const last = keys.pop() as string;
  const parent = keys.reduce<Draft>((at, key) => {
    // An uploaded file can hold anything here. Only an object or a list can be written into.
    if (at[key] === null || typeof at[key] !== 'object') at[key] = {};
    return at[key] as Draft;
  }, next);
  parent[last] = value;
  return next;
}

/** An empty box means "not given", which is different from an empty string. */
function withoutBlanks(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutBlanks);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== '')
      .map(([k, v]) => [k, withoutBlanks(v)]),
  );
}

function check(value: unknown): { data: OnboardingCase } | { problems: Problems } {
  const result = OnboardingCase.safeParse(value);
  if (result.success) return { data: result.data };
  return {
    problems: Object.fromEntries(
      result.error.issues.map((i) => [
        i.path.join('.'),
        i.code === 'invalid_type' && read(value, i.path.join('.')) === undefined ? 'Required' : i.message,
      ]),
    ),
  };
}

export function NewCase({ from, cases, onCreated }: { from: string | null; cases: CaseSummary[]; onCreated: (c: CaseSummary) => void }) {
  const [draft, setDraft] = useState<Draft>(blank);
  const [problems, setProblems] = useState<Problems>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!from) return;
    let current = true;
    api.case(from).then(
      ({ payload }) => {
        if (!current) return;
        setDraft({ ...structuredClone(payload), reference: newReference() });
        setProblems({});
      },
      (e: unknown) => current && setError(messageOf(e)),
    );
    return () => {
      current = false;
    };
  }, [from]);

  const save = async (value: unknown, source: 'FORM' | 'UPLOAD') => {
    const checked = check(value);
    if ('problems' in checked) {
      setProblems(checked.problems);
      const count = Object.keys(checked.problems).length;
      setError(
        `${source === 'UPLOAD' ? 'The file was loaded into the form, but ' : ''}${count} field${count === 1 ? ' needs' : 's need'} attention.`,
      );
      return;
    }
    setProblems({});
    setError(null);
    setSaving(true);
    try {
      onCreated(await api.createCase(checked.data, source));
    } catch (e) {
      if (e instanceof ApiError) setProblems(Object.fromEntries(e.details.map((d) => [d.path.replace(/^case\./, ''), d.message])));
      setError(messageOf(e));
    } finally {
      setSaving(false);
    }
  };

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 200_000) {
      setError('That file is larger than 200 KB. A case file is normally a few kilobytes.');
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(await file.text());
    } catch {
      setError(`${file.name} is not valid JSON.`);
      return;
    }
    if (!isDraft(value)) {
      setError(`${file.name} does not contain a single case.`);
      return;
    }
    // Shown in the form too, so any problem can be fixed here.
    setDraft({ ...blank(), ...value, documents: Array.isArray(value.documents) ? value.documents.filter(isDraft) : [] });
    await save(value, 'UPLOAD');
  };

  const field = (path: string, label: string, options: FieldOptions = {}) => (
    <Field
      key={path}
      path={path}
      label={label}
      value={read(draft, path)}
      problem={problems[path]}
      onChange={(value) => setDraft((d) => write(d, path, value))}
      {...options}
    />
  );
  const documents = draft.documents as Draft[];
  const previousNames = read(draft, 'customer.previousNames');

  return (
    <div className="page">
      <h1>New case</h1>
      <p className="lead">Use made-up details only. Never enter a real person’s information.</p>

      <section className="panel start-from">
        <label className="field">
          <span>Start from an existing case</span>
          <select value={from ?? ''} onChange={(e) => (location.hash = e.target.value ? `#/new?from=${e.target.value}` : '#/new')}>
            <option value="">Blank form</option>
            {cases.map((c) => (
              <option key={c.id} value={c.id}>
                {c.reference}, {c.applicantName}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Or upload a case file (JSON)</span>
          <input type="file" accept="application/json,.json" onChange={upload} />
        </label>
      </section>

      <form
        className="panel case-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save(withoutBlanks(draft), 'FORM');
        }}
      >
        <Section title="Case">
          {field('reference', 'Reference')}
          {field('submittedAt', 'Submitted on', { type: 'date' })}
        </Section>
        <Section title="Customer">
          {field('customer.fullName', 'Full name')}
          <Field
            path="customer.previousNames"
            label="Previous names, separated by commas"
            value={Array.isArray(previousNames) ? previousNames.join(',') : previousNames}
            problem={problems['customer.previousNames']}
            onChange={(value) =>
              setDraft((d) => write(d, 'customer.previousNames', value === '' ? [] : String(value).split(',')))
            }
          />
          {field('customer.dateOfBirth', 'Date of birth', { type: 'date' })}
          {field('customer.nationality', 'Nationality (two-letter code)')}
          {field('customer.email', 'Email', { type: 'email' })}
          {field('customer.phone', 'Phone')}
        </Section>
        <Section title="Identity">
          {field('identity.documentType', 'Identity document', { choices: IdentityDocumentType.options })}
          {field('identity.documentNumber', 'Document number')}
          {field('identity.issuingCountry', 'Issuing country (two-letter code)')}
          {field('identity.expiryDate', 'Expiry date', { type: 'date' })}
        </Section>
        <Section title="Address">
          {field('address.line1', 'Address line 1')}
          {field('address.line2', 'Address line 2 (optional)')}
          {field('address.city', 'City')}
          {field('address.postcode', 'Postcode')}
          {field('address.country', 'Country (two-letter code)')}
        </Section>
        <Section title="Employment or company">
          {field('employment.status', 'Status', { choices: EmploymentStatus.options })}
          {field('employment.employerName', 'Employer or company (optional)')}
          {field('employment.jobTitle', 'Job title (optional)')}
          {field('employment.industry', 'Industry (optional)')}
          {field('employment.companyRegistrationNumber', 'Company number (optional)')}
          {field('employment.annualIncome', 'Annual income in GBP', { type: 'number' })}
          {field('employment.sourceOfFunds', 'Source of funds')}
        </Section>
        <Section title="Risk indicators">
          {field('riskIndicators.sanctionsScreening', 'Sanctions screening', { choices: SanctionsScreening.options })}
          {field('riskIndicators.expectedMonthlyTurnover', 'Expected monthly turnover in GBP', { type: 'number' })}
          {field('riskIndicators.politicallyExposed', 'Politically exposed person', { type: 'checkbox' })}
          {field('riskIndicators.adverseMedia', 'Adverse media found', { type: 'checkbox' })}
        </Section>

        <h2>Documents</h2>
        {documents.map((document, index) => {
          const at = `documents.${index}`;
          return (
            <Section
              key={String(document.id)}
              title={sentence(String(document.type ?? 'Document'))}
              action={
                <button
                  type="button"
                  className="quiet"
                  onClick={() => setDraft((d) => ({ ...d, documents: documents.filter((_, i) => i !== index) }))}
                >
                  Remove
                </button>
              }
            >
              {field(`${at}.type`, 'Type', { choices: DocumentType.options })}
              {field(`${at}.fileName`, 'File name')}
              {field(`${at}.issueDate`, 'Issued on', { type: 'date' })}
              {field(`${at}.expiryDate`, 'Expires on (if it does)', { type: 'date' })}
              {(EXTRACTED[document.type as DocumentType] ?? []).map(([key, label]) =>
                field(`${at}.extracted.${key}`, label, EXTRACTED_TYPE[key]),
              )}
              {field(`${at}.legible`, 'Can be read', { type: 'checkbox' })}
            </Section>
          );
        })}
        <button
          type="button"
          onClick={() => setDraft((d) => ({ ...d, documents: [...documents, newDocument('PROOF_OF_ADDRESS')] }))}
        >
          Add a document
        </button>

        <Section title="Applicant notes">{field('applicantNotes', 'Notes (optional)', { type: 'textarea' })}</Section>

        {error && (
          <Notice tone="bad">
            <p>{error}</p>
            {Object.keys(problems).length > 0 && (
              <ul>
                {Object.entries(problems).map(([path, message]) => (
                  <li key={path}>
                    <code>{path || 'case'}</code> {message}
                  </li>
                ))}
              </ul>
            )}
          </Notice>
        )}
        <button type="submit" className="primary" disabled={saving}>
          {saving ? 'Creating…' : 'Create case'}
        </button>
      </form>
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <fieldset className="form-section">
      <legend>{title}</legend>
      {action}
      <div className="form-grid">{children}</div>
    </fieldset>
  );
}

interface FieldOptions {
  type?: 'text' | 'date' | 'email' | 'number' | 'checkbox' | 'textarea';
  choices?: readonly string[];
}

interface FieldProps extends FieldOptions {
  path: string;
  label: string;
  value: unknown;
  problem?: string | undefined;
  onChange: (value: unknown) => void;
}

function Field({ path, label, value, problem, onChange, type = 'text', choices }: FieldProps) {
  const id = `f-${path}`;
  const common = { id, 'aria-invalid': problem !== undefined, 'aria-describedby': problem ? `${id}-problem` : undefined };
  const text = value === undefined || value === null ? '' : String(value);

  if (type === 'checkbox') {
    return (
      <label className="field-check">
        <input {...common} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        {label}
      </label>
    );
  }
  return (
    <div className={`field${type === 'textarea' ? ' field-wide' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {choices ? (
        <select {...common} value={text} onChange={(e) => onChange(e.target.value)}>
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {sentence(choice)}
            </option>
          ))}
        </select>
      ) : type === 'textarea' ? (
        <textarea {...common} rows={3} value={text} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input
          {...common}
          type={type}
          value={text}
          autoComplete="off"
          onChange={(e) => onChange(type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)}
        />
      )}
      {problem && (
        <p className="problem" id={`${id}-problem`}>
          {problem}
        </p>
      )}
    </div>
  );
}
