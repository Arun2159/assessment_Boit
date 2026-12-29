import { randomUUID } from 'node:crypto';
import type {
  AgentErrorKind,
  AgentExecution,
  AgentId,
  AutonomyMode,
  FaultPlan,
  HumanDecision,
  ParsedDecision,
  PolicyGateResult,
  RunStatus,
  RunSummary,
  TerminationReason,
  ToolCallRecord,
  WorkflowState,
} from '@boit/shared';
import { conflict, notFound } from '../errors.ts';
import { canTransition, isTerminal } from '../workflow/stateMachine.ts';
import type { Db } from './database.ts';

export interface RunRecord extends RunSummary {
  provider: string;
  fault: FaultPlan | null;
  state: WorkflowState;
  gate: PolicyGateResult | null;
  terminationReason: TerminationReason | null;
}

interface RunRow {
  id: string;
  case_id: string;
  autonomy_mode: AutonomyMode;
  status: RunStatus;
  provider: string;
  fault: string | null;
  state: string;
  gate: string | null;
  termination_reason: TerminationReason | null;
  started_at: string;
  finished_at: string | null;
}

interface ExecutionRow {
  id: string;
  agent_id: AgentId;
  dispatch: number;
  attempt: number;
  status: AgentExecution['status'];
  input: string;
  output: string | null;
  tool_calls: string;
  error_kind: AgentErrorKind | null;
  error: string | null;
  model: string;
  prompt_version: string;
  input_tokens: number;
  output_tokens: number;
  started_at: string;
  duration_ms: number | null;
}

export interface ExecutionStart {
  runId: string;
  agentId: AgentId;
  dispatch: number;
  attempt: number;
  input: unknown;
  model: string;
  promptVersion: string;
}

export interface ExecutionEnd {
  status: 'COMPLETED' | 'FAILED';
  output?: unknown;
  toolCalls: ToolCallRecord[];
  errorKind?: AgentErrorKind;
  error?: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
}

export const emptyState = (): WorkflowState => ({
  results: {},
  clarification: null,
  clarificationsUsed: 0,
  dispatches: 0,
  finalRecommendation: null,
});

export class RunRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  create(input: { caseId: string; autonomyMode: AutonomyMode; provider: string; fault: FaultPlan | null }): RunRecord {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO workflow_runs (id, case_id, autonomy_mode, status, provider, fault, state, started_at)
         VALUES (?, ?, ?, 'QUEUED', ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.caseId,
        input.autonomyMode,
        input.provider,
        input.fault ? JSON.stringify(input.fault) : null,
        JSON.stringify(emptyState()),
        new Date().toISOString(),
      );
    return this.get(id);
  }

  get(id: string): RunRecord {
    const row = this.db.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(id) as unknown as RunRow | undefined;
    if (!row) throw notFound('Run');
    return toRecord(row);
  }

  listForCase(caseId: string): RunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM workflow_runs WHERE case_id = ? ORDER BY started_at DESC, rowid DESC')
      .all(caseId) as unknown as RunRow[];
    return rows.map(toRecord);
  }

  listAll(): RunRecord[] {
    return (this.db.prepare('SELECT * FROM workflow_runs').all() as unknown as RunRow[]).map(toRecord);
  }

  listByStatus(...statuses: RunStatus[]): RunRecord[] {
    return this.listAll().filter((run) => statuses.includes(run.status));
  }

  /** Moves a run on only if it is still where the caller thinks it is, so two callers cannot both win. */
  transition(id: string, from: RunStatus, to: RunStatus, reason?: TerminationReason): void {
    if (!canTransition(from, to)) throw conflict(`A run cannot move from ${from} to ${to}`);
    const result = this.db
      .prepare(
        `UPDATE workflow_runs SET status = ?, termination_reason = ?, finished_at = ? WHERE id = ? AND status = ?`,
      )
      .run(to, reason ?? null, isTerminal(to) ? new Date().toISOString() : null, id, from);
    if (result.changes !== 1) throw conflict(`This run is no longer ${from.toLowerCase().replace('_', ' ')}`);
  }

  saveState(id: string, state: WorkflowState): void {
    this.db.prepare('UPDATE workflow_runs SET state = ? WHERE id = ?').run(JSON.stringify(state), id);
  }

  saveGate(id: string, gate: PolicyGateResult): void {
    this.db.prepare('UPDATE workflow_runs SET gate = ? WHERE id = ?').run(JSON.stringify(gate), id);
  }

  /* ---------- Agent executions ---------- */

  startExecution(start: ExecutionStart): string {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO agent_executions (id, run_id, agent_id, dispatch, attempt, status, input, model, prompt_version, started_at)
         VALUES (?, ?, ?, ?, ?, 'RUNNING', ?, ?, ?, ?)`,
      )
      .run(
        id,
        start.runId,
        start.agentId,
        start.dispatch,
        start.attempt,
        JSON.stringify(start.input),
        start.model,
        start.promptVersion,
        new Date().toISOString(),
      );
    return id;
  }

  finishExecution(id: string, end: ExecutionEnd): void {
    this.db
      .prepare(
        `UPDATE agent_executions
         SET status = ?, output = ?, tool_calls = ?, error_kind = ?, error = ?, model = ?, input_tokens = ?,
             output_tokens = ?, duration_ms = ?
         WHERE id = ?`,
      )
      .run(
        end.status,
        end.output === undefined ? null : JSON.stringify(end.output),
        JSON.stringify(end.toolCalls),
        end.errorKind ?? null,
        end.error ?? null,
        end.model,
        end.inputTokens,
        end.outputTokens,
        end.durationMs,
        id,
      );
  }

  /** Closes attempts that were in flight when the process stopped. */
  abandonOpenExecutions(runId: string): number {
    const result = this.db
      .prepare(
        `UPDATE agent_executions SET status = 'FAILED', error_kind = 'INTERNAL', error = 'Interrupted by a server restart'
         WHERE run_id = ? AND status = 'RUNNING'`,
      )
      .run(runId);
    return Number(result.changes);
  }

  executions(runId: string): AgentExecution[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_executions WHERE run_id = ? ORDER BY started_at, rowid')
      .all(runId) as unknown as ExecutionRow[];
    return rows.map((row) => ({
      id: row.id,
      agentId: row.agent_id,
      dispatch: row.dispatch,
      attempt: row.attempt,
      status: row.status,
      input: JSON.parse(row.input) as unknown,
      output: row.output ? (JSON.parse(row.output) as unknown) : null,
      toolCalls: JSON.parse(row.tool_calls) as ToolCallRecord[],
      errorKind: row.error_kind,
      error: row.error,
      model: row.model,
      promptVersion: row.prompt_version,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      startedAt: row.started_at,
      durationMs: row.duration_ms,
    }));
  }

  /* ---------- Human decisions ---------- */

  recordDecision(runId: string, decision: ParsedDecision, agreesWithAi: boolean): string {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO human_decisions (id, run_id, decision, reviewer, comment, agrees_with_ai, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        runId,
        decision.decision,
        decision.reviewer,
        decision.comment,
        agreesWithAi ? 1 : 0,
        new Date().toISOString(),
      );
    return id;
  }

  decision(runId: string): (HumanDecision & { id: string }) | null {
    const row = this.db.prepare('SELECT * FROM human_decisions WHERE run_id = ?').get(runId) as
      | {
          id: string;
          decision: HumanDecision['decision'];
          reviewer: string;
          comment: string;
          agrees_with_ai: number;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      decision: row.decision,
      reviewer: row.reviewer,
      comment: row.comment,
      agreesWithAi: row.agrees_with_ai === 1,
      createdAt: row.created_at,
    };
  }
}

function toRecord(row: RunRow): RunRecord {
  return {
    id: row.id,
    caseId: row.case_id,
    autonomyMode: row.autonomy_mode,
    status: row.status,
    provider: row.provider,
    fault: row.fault ? (JSON.parse(row.fault) as FaultPlan) : null,
    state: JSON.parse(row.state) as WorkflowState,
    gate: row.gate ? (JSON.parse(row.gate) as PolicyGateResult) : null,
    terminationReason: row.termination_reason,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}
