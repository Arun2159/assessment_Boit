import type { AgentDescriptor, RunDetail } from '@boit/shared';
import { AGENT_LABEL, ERROR_LABEL } from '../labels.ts';
import { Json, Tag } from './ui.tsx';

/** Everything one agent was told, did and returned. */
export function AgentDetail({ agent, run, onClose }: { agent: AgentDescriptor; run: RunDetail; onClose: () => void }) {
  const attempts = run.executions.filter((e) => e.agentId === agent.id);
  const result = run.state.results[agent.id];

  return (
    <section className="agent-detail" aria-label={`${agent.name} detail`}>
      <header>
        <h3>{agent.name}</h3>
        <button type="button" className="quiet" onClick={onClose}>
          Close
        </button>
      </header>
      <dl className="facts">
        <dt>Goal</dt>
        <dd>{agent.goal}</dd>
        <dt>Role</dt>
        <dd>{agent.role}</dd>
        <dt>Waits for</dt>
        <dd>{agent.dependsOn.length ? agent.dependsOn.map((id) => AGENT_LABEL[id]).join(', ') : 'Nothing, it starts at once'}</dd>
        <dt>Tools</dt>
        <dd>
          <ul className="plain">
            {agent.tools.map((tool) => (
              <li key={tool.name}>
                <code>{tool.name}</code> {tool.description}
              </li>
            ))}
          </ul>
        </dd>
      </dl>

      {attempts.length === 0 && <p>{result?.status === 'SKIPPED' ? result.reason : 'This agent has not run.'}</p>}
      {attempts.map((attempt) => (
        <article key={attempt.id} className="attempt">
          <header>
            <strong>
              Dispatch {attempt.dispatch}, attempt {attempt.attempt}
            </strong>
            {attempt.status === 'COMPLETED' && <Tag tone="good">Completed</Tag>}
            {attempt.status === 'RUNNING' && <Tag tone="info">Working</Tag>}
            {attempt.status === 'FAILED' && <Tag tone="bad">{attempt.errorKind ? ERROR_LABEL[attempt.errorKind] : 'Failed'}</Tag>}
            <span className="muted">
              {attempt.durationMs !== null && `${attempt.durationMs} ms, `}
              {attempt.model}, prompt {attempt.promptVersion}
              {attempt.outputTokens > 0 && `, ${attempt.inputTokens + attempt.outputTokens} tokens`}
            </span>
          </header>
          {attempt.error && <p className="attempt-error">{attempt.error}</p>}
          <Json label="Input handed to the agent" value={attempt.input} />
          {attempt.toolCalls.length > 0 && <Json label={`Tool calls (${attempt.toolCalls.length})`} value={attempt.toolCalls} />}
          {attempt.output !== null && <Json label="Validated output" value={attempt.output} />}
        </article>
      ))}
    </section>
  );
}
