import type {
  AgentExecution,
  AgentId,
  DocumentCompletenessOutput,
  IdentityConsistencyOutput,
  RecommendationOutput,
  RiskIndicatorOutput,
  RunDetail,
} from '@boit/shared';
import { isActive } from '../hooks.ts';
import { ACTION_LABEL, AGENT_LABEL, DECISION, type Tone } from '../labels.ts';

interface NodeState {
  tone: Tone;
  headline: string;
  note: string;
  working?: boolean;
}

function verdict(execution: AgentExecution): Pick<NodeState, 'headline' | 'tone'> {
  switch (execution.agentId) {
    case 'document-completeness': {
      const { verdict } = execution.output as DocumentCompletenessOutput;
      return verdict === 'COMPLETE' ? { headline: 'Complete', tone: 'good' } : { headline: 'Incomplete', tone: 'warn' };
    }
    case 'identity-consistency': {
      const { verdict } = execution.output as IdentityConsistencyOutput;
      if (verdict === 'CONSISTENT') return { headline: 'Consistent', tone: 'good' };
      return verdict === 'INCONSISTENT'
        ? { headline: 'Inconsistent', tone: 'bad' }
        : { headline: 'Inconclusive', tone: 'warn' };
    }
    case 'risk-indicator': {
      const { riskLevel } = execution.output as RiskIndicatorOutput;
      if (riskLevel === 'LOW') return { headline: 'Low risk', tone: 'good' };
      if (riskLevel === 'MEDIUM') return { headline: 'Medium risk', tone: 'warn' };
      return { headline: riskLevel === 'HIGH' ? 'High risk' : 'Prohibited', tone: 'bad' };
    }
    case 'recommendation': {
      const { result } = execution.output as RecommendationOutput;
      if (result.kind === 'CLARIFICATION') return { headline: 'Asked a question', tone: 'info' };
      return { headline: result.decision === 'REFER' ? 'Refer' : DECISION[result.decision].label, tone: DECISION[result.decision].tone };
    }
  }
}

function agentState(run: RunDetail, id: AgentId): NodeState {
  const mine = run.executions.filter((e) => e.agentId === id);
  const last = mine.at(-1);
  const result = run.state.results[id];

  if (!last) {
    if (result?.status === 'SKIPPED') return { tone: 'neutral', headline: 'Skipped', note: result.reason };
    return { tone: 'neutral', headline: 'Waiting', note: isActive(run) ? 'For its inputs' : 'Did not run' };
  }
  const visits = new Set(mine.map((e) => e.dispatch)).size;
  const retries = mine.filter((e) => e.status === 'FAILED').length;
  const history = [visits > 1 && `Ran ${visits} times`, retries > 0 && `${retries} failed attempt${retries > 1 ? 's' : ''}`];
  const note = history.filter(Boolean).join(', ');

  if (last.status === 'RUNNING') {
    return { tone: 'info', headline: 'Working', note: note || `Attempt ${last.attempt}`, working: true };
  }
  if (last.status === 'FAILED') {
    return isActive(run) && !result
      ? { tone: 'warn', headline: 'Retrying', note: last.error ?? '', working: true }
      : { tone: 'bad', headline: 'Failed', note: last.error ?? '' };
  }
  const calls = last.toolCalls.length;
  return { ...verdict(last), note: note || `${calls} tool call${calls === 1 ? '' : 's'}` };
}

function gateState(run: RunDetail): NodeState {
  if (!run.gate) return { tone: 'neutral', headline: 'Waiting', note: 'For a recommendation' };
  const passed = run.gate.checks.filter((c) => c.passed).length;
  const note = `${passed} of ${run.gate.checks.length} checks passed`;
  return run.gate.result === 'AUTO_AUTHORISED'
    ? { tone: 'good', headline: 'Authorised', note }
    : { tone: 'warn', headline: 'Person needed', note };
}

function actionState(run: RunDetail): NodeState {
  if (run.action) {
    return {
      tone: run.action.type === 'OPEN_ACCOUNT' ? 'good' : run.action.type === 'DECLINE_APPLICATION' ? 'bad' : 'warn',
      headline: ACTION_LABEL[run.action.type],
      note: run.action.authorisedBy === 'POLICY' ? 'Authorised by policy' : `Authorised by ${run.decision?.reviewer ?? 'a person'}`,
    };
  }
  return { tone: 'neutral', headline: 'None taken', note: run.status === 'AWAITING_HUMAN' ? 'Needs a decision first' : 'Needs authorisation' };
}

interface Props {
  run: RunDetail;
  selected: AgentId | null;
  onSelect: (id: AgentId | null) => void;
}

/** The workflow as it happens. Arrows are hand-offs; the two rows on the left run side by side. */
export function AgentFlow({ run, selected, onSelect }: Props) {
  const agent = (id: AgentId) => {
    const state = agentState(run, id);
    return (
      <button
        type="button"
        key={id}
        className={`node node-${state.tone}${state.working ? ' node-working' : ''}`}
        aria-pressed={selected === id}
        onClick={() => onSelect(selected === id ? null : id)}
      >
        <NodeBody kind={`${AGENT_LABEL[id]} Agent`} state={state} />
      </button>
    );
  };
  const gate = gateState(run);
  const action = actionState(run);
  const asked = run.state.clarificationsUsed > 0;

  return (
    <div className="flow" aria-label="Workflow">
      <div className="flow-specialists">
        {agent('document-completeness')}
        <div className="flow-col">{agent('identity-consistency')}</div>
        <div className="flow-wide">{agent('risk-indicator')}</div>
      </div>
      <div className="flow-col">
        {agent('recommendation')}
        {asked && <p className="flow-loop">Sent one question back to Identity Consistency</p>}
      </div>
      <div className="flow-col flow-control">
        <div className={`node node-static node-${gate.tone}`}>
          <NodeBody kind="Policy gate" state={gate} />
        </div>
        <div className={`node node-static node-${action.tone}`}>
          <NodeBody kind="Action" state={action} />
        </div>
      </div>
    </div>
  );
}

function NodeBody({ kind, state }: { kind: string; state: NodeState }) {
  return (
    <>
      <span className="node-kind">{kind}</span>
      <span className="node-headline">{state.headline}</span>
      <span className="node-note">{state.note}</span>
    </>
  );
}
