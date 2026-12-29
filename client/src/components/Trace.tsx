import type { AgentId, AuditEvent, AuditVerification, RunDetail } from '@boit/shared';
import { useState } from 'react';
import { api, messageOf } from '../api.ts';
import { AGENT_LABEL } from '../labels.ts';

const ACTOR_LABEL: Record<AuditEvent['actorType'], string> = {
  SUPERVISOR: 'Supervisor',
  AGENT: 'Agent',
  POLICY: 'Policy gate',
  HUMAN: 'Person',
  ACTION: 'Action service',
  SYSTEM: 'System',
};

const actorName = (event: AuditEvent): string => {
  if (event.actorType === 'AGENT') return AGENT_LABEL[event.actor as AgentId] ?? event.actor;
  if (event.actorType === 'HUMAN') return event.actor;
  return ACTOR_LABEL[event.actorType];
};

const isTrouble = (type: string): boolean => /FAILED|BLOCKED/.test(type);

export function Trace({ run }: { run: RunDetail }) {
  const [check, setCheck] = useState<{ runId: string; events: number; text: string; ok: boolean } | null>(null);
  const start = Date.parse(run.events[0]?.at ?? run.startedAt);

  const verify = async () => {
    const show = (text: string, ok: boolean) => setCheck({ runId: run.id, events: run.events.length, text, ok });
    try {
      const result: AuditVerification = await api.verifyAudit(run.id);
      show(
        result.valid
          ? `Intact: all ${result.events} hashes match`
          : `Broken at event ${result.firstBrokenSeq}: the record was changed`,
        result.valid,
      );
    } catch (e) {
      show(messageOf(e), false);
    }
  };
  const current = check?.runId === run.id && check.events === run.events.length ? check : null;

  return (
    <div className="trace">
      <div className="trace-head">
        <p className="muted">Every step, in order. Each entry is chained to the one before it by hash.</p>
        <button type="button" onClick={verify}>
          Check integrity
        </button>
        {current && (
          <span role="status" className={current.ok ? 'text-good' : 'text-bad'}>
            {current.text}
          </span>
        )}
      </div>
      <ol>
        {run.events.map((event) => (
          <li key={event.runSeq} className={isTrouble(event.type) ? 'trace-trouble' : undefined}>
            <span className="trace-time">+{((Date.parse(event.at) - start) / 1000).toFixed(2)}s</span>
            <span className="trace-actor">{actorName(event)}</span>
            <div>
              <p>{event.message}</p>
              <details>
                <summary>{event.type}</summary>
                <pre>{JSON.stringify({ data: event.data, prevHash: event.prevHash, hash: event.hash }, null, 2)}</pre>
              </details>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
