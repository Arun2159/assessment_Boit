import type { RunDetail, SpecialistAgentId } from '@boit/shared';
import { severityRank } from '@boit/shared';
import { AGENT_LABEL, ERROR_LABEL, percent, SEVERITY_TONE, sentence } from '../labels.ts';
import { Tag } from './ui.tsx';

const SPECIALISTS: SpecialistAgentId[] = ['document-completeness', 'identity-consistency', 'risk-indicator'];

export function Findings({ run }: { run: RunDetail }) {
  return (
    <div className="findings">
      {SPECIALISTS.map((id) => {
        const result = run.state.results[id];
        return (
          <section key={id}>
            <h3>{AGENT_LABEL[id]} Agent</h3>
            {!result && <p className="muted">No result yet.</p>}
            {result?.status === 'SKIPPED' && <p className="muted">Skipped. {result.reason}.</p>}
            {result?.status === 'FAILED' && (
              <p>
                <Tag tone="bad">{ERROR_LABEL[result.errorKind]}</Tag> No result after {result.attempts} attempt
                {result.attempts === 1 ? '' : 's'}. {result.error}
              </p>
            )}
            {result?.status === 'COMPLETED' && (
              <>
                <p>
                  {result.output.summary} <span className="muted">Confidence {percent(result.output.confidence)}.</span>
                </p>
                {[...result.output.findings]
                  .sort((a, b) => severityRank(b.severity) - severityRank(a.severity))
                  .map((finding) => (
                    <article key={finding.id} className="finding">
                      <header>
                        <Tag tone={SEVERITY_TONE[finding.severity]}>{sentence(finding.severity)}</Tag>
                        <strong>{finding.title}</strong>
                        <code>{finding.id}</code>
                      </header>
                      <p>{finding.detail}</p>
                      <ul>
                        {finding.evidence.map((fact) => (
                          <li key={fact}>{fact}</li>
                        ))}
                      </ul>
                    </article>
                  ))}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
