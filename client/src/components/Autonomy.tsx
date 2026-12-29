import type { MetaResponse } from '@boit/shared';
import { api } from '../api.ts';
import { useLoad } from '../hooks.ts';
import { percent } from '../labels.ts';
import { Notice } from './ui.tsx';

const LEVELS = [
  { name: 'Shadow', detail: 'The gate records what it would have done. A person decides every case.', where: 'Human approval mode' },
  { name: 'Clean approvals only', detail: 'Low-risk approvals finish alone. Everything else goes to a person.', where: 'Exception mode' },
  { name: 'Agents gather evidence', detail: 'Agents may request missing documents and review again. Still no automatic rejections.', where: 'Not built' },
  { name: 'Wider limits by segment', detail: 'Limits rise one customer segment at a time, with a sample always checked by people.', where: 'Not built' },
];

/** The evidence a bank would want before letting more cases finish alone. */
export function Autonomy({ meta }: { meta: MetaResponse }) {
  const { data, error } = useLoad('metrics', api.metrics);
  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!data) return <p className="muted">Loading…</p>;

  const rows: [string, string, string][] = [
    ['Reviews finished', String(data.finished), `${data.autoAuthorised} without a person`],
    [
      'People agreed with the agents',
      data.agreementRate === null ? 'No decisions yet' : percent(data.agreementRate),
      `${data.humanAgreed} of ${data.humanDecisions} decisions`,
    ],
    [
      'Shadow approvals people confirmed',
      data.shadowEligible === 0 ? 'None yet' : percent(data.shadowAgreed / data.shadowEligible),
      `${data.shadowAgreed} of ${data.shadowEligible} cases that would have finished alone`,
    ],
  ];

  return (
    <div className="page">
      <h1>Is it safe to automate more?</h1>
      <p className="lead">
        The policy gate runs on every case, even when a person decides. That shows how often automation would have been
        right before anyone relies on it.
      </p>
      <dl className="measures">
        {rows.map(([label, value, note]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
            <dd className="muted">{note}</dd>
          </div>
        ))}
      </dl>
      <h2>Steps towards autonomy</h2>
      <ol className="levels">
        {LEVELS.map((level) => (
          <li key={level.name}>
            <strong>{level.name}</strong>
            <span>{level.detail}</span>
            <span className="muted">{level.where}</span>
          </li>
        ))}
      </ol>
      <p className="muted">
        Policy {meta.policyVersion}. The kill switch is {meta.killSwitch ? 'on: every case goes to a person' : 'off'}.
      </p>
    </div>
  );
}
