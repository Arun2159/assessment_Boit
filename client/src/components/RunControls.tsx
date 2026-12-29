import { AgentId, AutonomyMode, FaultPlan, type RunSummary, type StartRunRequest } from '@boit/shared';
import { useState } from 'react';
import { api, messageOf } from '../api.ts';
import { AGENT_LABEL, FAULT_LABEL, MODE_LABEL } from '../labels.ts';
import { Notice } from './ui.tsx';

interface Props {
  caseId: string;
  busy: boolean;
  hasRun: boolean;
  faultsAllowed: boolean;
  onStarted: (run: RunSummary) => void;
}

const FAULTS = AgentId.options.flatMap((agentId) =>
  FaultPlan.shape.kind.options.map((kind) => ({ value: `${agentId}:${kind}`, agentId, kind })),
);

export function RunControls({ caseId, busy, hasRun, faultsAllowed, onStarted }: Props) {
  const [mode, setMode] = useState<AutonomyMode>('HUMAN_APPROVAL_REQUIRED');
  const [faultValue, setFaultValue] = useState('');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setStarting(true);
    setError(null);
    const fault = FAULTS.find((f) => f.value === faultValue);
    const request: StartRunRequest = {
      autonomyMode: mode,
      fault: fault ? { agentId: fault.agentId, kind: fault.kind } : null,
    };
    try {
      onStarted(await api.startRun(caseId, request));
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setStarting(false);
    }
  };

  return (
    <section className="panel controls" aria-label="Start a review">
      <fieldset className="modes">
        <legend>How much may finish without a person?</legend>
        {AutonomyMode.options.map((option) => (
          <label key={option} className="mode">
            <input type="radio" name="mode" checked={mode === option} onChange={() => setMode(option)} />
            <span>
              <strong>{MODE_LABEL[option].title}</strong>
              <small>{MODE_LABEL[option].detail}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="controls-go">
        {faultsAllowed && (
          <label className="field">
            <span>Simulate a failure</span>
            <select value={faultValue} onChange={(e) => setFaultValue(e.target.value)}>
              <option value="">None</option>
              {AgentId.options.map((id) => (
                <optgroup key={id} label={`${AGENT_LABEL[id]} Agent`}>
                  {FAULTS.filter((f) => f.agentId === id).map((f) => (
                    <option key={f.value} value={f.value}>
                      {AGENT_LABEL[id]}: {FAULT_LABEL[f.kind]}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        )}
        <button type="button" className="primary" disabled={busy || starting} onClick={start}>
          {busy ? 'Agents working…' : hasRun ? 'Review again' : 'Start review'}
        </button>
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
    </section>
  );
}
