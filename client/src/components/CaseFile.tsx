import { formatAddress, formatMoney, type OnboardingCase } from '@boit/shared';
import type { ReactNode } from 'react';
import { sentence } from '../labels.ts';

const yesNo = (value: boolean): string => (value ? 'Yes' : 'No');

function Group({ title, rows }: { title: string; rows: [string, ReactNode][] }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl className="facts">
        {rows
          .filter(([, value]) => value !== undefined && value !== '')
          .map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
      </dl>
    </section>
  );
}

export function CaseFile({ payload }: { payload: OnboardingCase }) {
  const { customer, identity, address, employment, riskIndicators: risk } = payload;
  const download = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(payload, null, 2))}`;

  return (
    <div>
      <div className="case-file">
        <Group
          title="Customer"
          rows={[
            ['Name', customer.fullName],
            ['Previous names', customer.previousNames.join(', ')],
            ['Date of birth', customer.dateOfBirth],
            ['Nationality', customer.nationality],
            ['Email', customer.email],
            ['Phone', customer.phone],
          ]}
        />
        <Group
          title="Identity"
          rows={[
            ['Document', sentence(identity.documentType)],
            ['Number', identity.documentNumber],
            ['Issued by', identity.issuingCountry],
            ['Expires', identity.expiryDate],
            ['Address', formatAddress(address)],
          ]}
        />
        <Group
          title="Employment"
          rows={[
            ['Status', sentence(employment.status)],
            ['Employer or company', employment.employerName],
            ['Job title', employment.jobTitle],
            ['Industry', employment.industry && sentence(employment.industry)],
            ['Company number', employment.companyRegistrationNumber],
            ['Annual income', formatMoney(employment.annualIncome)],
            ['Source of funds', employment.sourceOfFunds],
          ]}
        />
        <Group
          title="Risk indicators"
          rows={[
            ['Politically exposed', yesNo(risk.politicallyExposed)],
            ['Sanctions screening', sentence(risk.sanctionsScreening)],
            ['Adverse media', yesNo(risk.adverseMedia)],
            ['Expected monthly turnover', formatMoney(risk.expectedMonthlyTurnover)],
          ]}
        />
      </div>

      <h3>Documents</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Type</th>
              <th>File</th>
              <th>Issued</th>
              <th>Expires</th>
              <th>Readable</th>
              <th>What it says</th>
            </tr>
          </thead>
          <tbody>
            {payload.documents.map((document) => (
              <tr key={document.id}>
                <td>{sentence(document.type)}</td>
                <td>{document.fileName}</td>
                <td>{document.issueDate ?? 'Not given'}</td>
                <td>{document.expiryDate ?? 'Does not expire'}</td>
                <td>{yesNo(document.legible)}</td>
                <td>{Object.values(document.extracted).join('; ') || 'Nothing could be read'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {payload.applicantNotes && (
        <>
          <h3>Applicant notes</h3>
          <blockquote>{payload.applicantNotes}</blockquote>
        </>
      )}
      <p className="case-file-foot">
        Submitted {payload.submittedAt}. Synthetic data.{' '}
        <a href={download} download={`${payload.reference}.json`}>
          Download as JSON
        </a>
      </p>
    </div>
  );
}
