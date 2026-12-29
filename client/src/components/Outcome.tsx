import type { Decision, FinalRecommendation, RunDetail } from '@boit/shared';
import { Decision as DecisionSchema } from '@boit/shared';
import { useState } from 'react';
import { api, messageOf } from '../api.ts';
import { ACTION_LABEL, AGENT_LABEL, DECISION, percent, time } from '../labels.ts';
import { Notice, Tag } from './ui.tsx';

const EFFECT = {
  SUPPORTS_APPROVAL: { label: 'For approval', tone: 'good' },
  NEEDS_REVIEW: { label: 'Needs review', tone: 'warn' },
  AGAINST_APPROVAL: { label: 'Against approval', tone: 'bad' },
} as const;

interface Props {
  run: RunDetail;
  onDecided: (run: RunDetail) => void;
  /** A refused decision can still add to the trace, so the run has to be read again. */
  onRefused: () => void;
}

export function Outcome({ run, onDecided, onRefused }: Props) {
  const recommendation = run.state.finalRecommendation;
  if (!recommendation) {
    return run.status === 'FAILED' ? (
      <Notice tone="bad">The review stopped on an unexpected error. No action was taken. You can start it again.</Notice>
    ) : null;
  }

  return (
    <section className="panel outcome" aria-label="Outcome">
      <RecommendationView recommendation={recommendation} />
      <div className="outcome-side">
        {run.status === 'AWAITING_HUMAN' && run.gate && (
          <DecisionForm run={run} advised={recommendation.decision} onDecided={onDecided} onRefused={onRefused} />
        )}
        <FinalOutcome run={run} />
        {run.gate && (
          <details className="checks" open={run.status !== 'AWAITING_HUMAN'}>
            <summary>
              Policy checks ({run.gate.checks.filter((c) => c.passed).length} of {run.gate.checks.length} passed)
            </summary>
            <ul>
              {run.gate.checks.map((check) => (
                <li key={check.id} className={check.passed ? 'check-pass' : 'check-fail'}>
                  <span className="check-mark">{check.passed ? 'Pass' : 'Hold'}</span>
                  <span>
                    {check.label}
                    <small>{check.detail}</small>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}

function RecommendationView({ recommendation }: { recommendation: FinalRecommendation }) {
  const { label, tone } = DECISION[recommendation.decision];
  return (
    <div className="recommendation">
      <p className="overline">
        {recommendation.source === 'AGENT' ? 'The agents recommend' : 'No agent recommendation, so the supervisor says'}
      </p>
      <h2 className={`decision decision-${tone}`}>{label}</h2>
      {recommendation.source === 'AGENT' && <p className="muted">Confidence {percent(recommendation.confidence)}</p>}
      <p className="rationale">{recommendation.rationale}</p>

      <h3>What this rests on</h3>
      <ul className="basis">
        {recommendation.basis.map((item) => (
          <li key={`${item.agentId}-${item.findingId}-${item.explanation}`}>
            <Tag tone={EFFECT[item.effect].tone}>{EFFECT[item.effect].label}</Tag>
            <span>
              {item.explanation}
              <small>
                {AGENT_LABEL[item.agentId]}
                {item.findingId && `, finding ${item.findingId}`}
              </small>
            </span>
          </li>
        ))}
      </ul>

      {recommendation.nextSteps.length > 0 && (
        <>
          <h3>Suggested next steps</h3>
          <ul className="steps">
            {recommendation.nextSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function FinalOutcome({ run }: { run: RunDetail }) {
  if (run.status === 'CANCELLED') return <Notice tone="neutral">A newer review replaced this one before anyone decided.</Notice>;
  if (!run.action) return null;
  return (
    <div className="final">
      <p className="overline">Final outcome</p>
      <p className="final-action">{ACTION_LABEL[run.action.type]}</p>
      {run.decision ? (
        <p>
          {run.decision.reviewer} decided this on {time(run.decision.createdAt)},{' '}
          {run.decision.agreesWithAi ? 'as recommended' : 'against the recommendation'}.
          {run.decision.comment && <q>{run.decision.comment}</q>}
        </p>
      ) : (
        <p>Authorised by {run.action.authorisationRef} on {time(run.action.createdAt)}. Every check passed, so no person was needed.</p>
      )}
      <p className="muted">Simulated. No banking system is connected.</p>
    </div>
  );
}

function DecisionForm({ run, advised, onDecided, onRefused }: Props & { advised: Decision }) {
  const [decision, setDecision] = useState<Decision | null>(null);
  const [reviewer, setReviewer] = useState('');
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const departing = decision !== null && decision !== advised;

  const submit = async () => {
    if (!decision) {
      setError('Choose a decision');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onDecided(await api.decide(run.id, { decision, reviewer, comment }));
    } catch (e) {
      setError(messageOf(e));
      onRefused();
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="decide"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3>Your decision is needed</h3>
      <ul className="reasons">
        {run.gate?.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      <fieldset className="choices">
        <legend>Decision</legend>
        {DecisionSchema.options.map((option) => (
          <label key={option}>
            <input type="radio" name="decision" checked={decision === option} onChange={() => setDecision(option)} />
            {DECISION[option].label}
            {option === advised && <small> (recommended)</small>}
          </label>
        ))}
      </fieldset>
      <label className="field">
        <span>Your name</span>
        <input value={reviewer} onChange={(e) => setReviewer(e.target.value)} required minLength={2} maxLength={80} autoComplete="off" />
      </label>
      <label className="field">
        <span>{departing ? 'Why depart from the recommendation?' : 'Comment (optional)'}</span>
        <textarea value={comment} onChange={(e) => setComment(e.target.value)} required={departing} maxLength={1000} rows={3} />
      </label>
      {error && <Notice tone="bad">{error}</Notice>}
      <button type="submit" className="primary" disabled={saving}>
        {saving ? 'Saving…' : 'Record decision and act'}
      </button>
    </form>
  );
}
