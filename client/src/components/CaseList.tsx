import type { CaseSummary } from '@boit/shared';
import { CASE_STATUS, RUN_STATUS } from '../labels.ts';
import { Tag } from './ui.tsx';

function statusOf(item: CaseSummary) {
  // A live review says more about the case than "open" does.
  const live = item.latestRunStatus;
  if (live === 'RUNNING' || live === 'QUEUED' || live === 'AWAITING_HUMAN') return RUN_STATUS[live];
  return CASE_STATUS[item.status];
}

export function CaseList({ cases, selectedId }: { cases: CaseSummary[]; selectedId: string | null }) {
  return (
    <ul className="case-list">
      {cases.map((item) => {
        const status = statusOf(item);
        return (
          <li key={item.id}>
            <a href={`#/cases/${item.id}`} aria-current={item.id === selectedId ? 'page' : undefined}>
              <span className="case-name">{item.applicantName}</span>
              <span className="case-ref">{item.reference}</span>
              <Tag tone={status.tone}>{status.label}</Tag>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
