import type { AgentId, MetaResponse } from '@boit/shared';
import { useCallback, useState } from 'react';
import { api } from '../api.ts';
import { isActive, useLoad, useRun } from '../hooks.ts';
import { CASE_STATUS, MODE_LABEL, RUN_STATUS, time } from '../labels.ts';
import { AgentDetail } from './AgentDetail.tsx';
import { AgentFlow } from './AgentFlow.tsx';
import { CaseFile } from './CaseFile.tsx';
import { Findings } from './Findings.tsx';
import { Outcome } from './Outcome.tsx';
import { RunControls } from './RunControls.tsx';
import { Trace } from './Trace.tsx';
import { Notice, Tag } from './ui.tsx';

type Tab = 'findings' | 'trace' | 'case';
const TABS: { id: Tab; label: string }[] = [
  { id: 'findings', label: 'Agent findings' },
  { id: 'trace', label: 'Execution trace' },
  { id: 'case', label: 'Case file' },
];

export function CasePage({ id, meta, onChanged }: { id: string; meta: MetaResponse; onChanged: () => void }) {
  const { data: detail, error, reload } = useLoad(`case:${id}`, () => api.case(id));
  const [chosenRun, setChosenRun] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('findings');
  const [agentId, setAgentId] = useState<AgentId | null>(null);

  const refresh = useCallback(() => {
    reload();
    onChanged();
  }, [reload, onChanged]);

  const runId = chosenRun ?? detail?.runs[0]?.id ?? null;
  const { run, error: runError, setRun } = useRun(runId, refresh);

  if (error) return <Notice tone="bad">{error}</Notice>;
  if (!detail) return <p className="muted">Loading…</p>;

  const status = CASE_STATUS[detail.status];
  const closed = detail.status === 'APPROVED' || detail.status === 'REJECTED';
  const agent = meta.agents.find((a) => a.id === agentId);
  const activeTab = run ? tab : 'case';

  return (
    <div className="page">
      <header className="case-head">
        <div>
          <h1>{detail.applicantName}</h1>
          <p className="muted">{detail.reference}</p>
        </div>
        <Tag tone={status.tone}>{status.label}</Tag>
        <a className="button" href={`#/new?from=${id}`}>
          Copy as new case
        </a>
      </header>

      {closed ? (
        <Notice tone="neutral">
          This case is closed, so it cannot be reviewed again. To try it with other settings, copy it as a new case.
        </Notice>
      ) : (
        <RunControls
          caseId={id}
          busy={run !== null && isActive(run)}
          hasRun={detail.runs.length > 0}
          faultsAllowed={meta.faultInjectionAllowed}
          onStarted={(started) => {
            setChosenRun(started.id);
            setAgentId(null);
            refresh();
          }}
        />
      )}
      {runError && <Notice tone="bad">{runError}</Notice>}

      {run && (
        <>
          <div className="run-head">
            <h2>Review</h2>
            <Tag tone={RUN_STATUS[run.status].tone}>{RUN_STATUS[run.status].label}</Tag>
            <span className="muted">{MODE_LABEL[run.autonomyMode].title}</span>
            {detail.runs.length > 1 && (
              <label className="field field-inline">
                <span>Show</span>
                <select value={run.id} onChange={(e) => setChosenRun(e.target.value)}>
                  {detail.runs.map((r, index) => (
                    <option key={r.id} value={r.id}>
                      {index === 0 ? 'Latest, ' : ''}
                      {time(r.startedAt)}, {RUN_STATUS[r.status].label.toLowerCase()}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <AgentFlow run={run} selected={agentId} onSelect={setAgentId} />
          {agent && <AgentDetail agent={agent} run={run} onClose={() => setAgentId(null)} />}
          <Outcome
            key={run.id}
            run={run}
            onDecided={(decided) => {
              setRun(decided);
              refresh();
            }}
            onRefused={() => void api.run(run.id).then(setRun, () => {})}
          />
        </>
      )}

      <section className="panel">
        <div className="tabs" role="tablist">
          {TABS.filter((t) => run || t.id === 'case').map((t) => (
            <button
              type="button"
              key={t.id}
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={activeTab === t.id}
              aria-controls="tab-panel"
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="tab-panel" aria-labelledby={`tab-${activeTab}`}>
          {activeTab === 'findings' && run && <Findings run={run} />}
          {activeTab === 'trace' && run && <Trace run={run} />}
          {activeTab === 'case' && <CaseFile payload={detail.payload} />}
        </div>
      </section>
    </div>
  );
}
