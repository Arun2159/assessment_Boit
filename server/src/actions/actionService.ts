import { randomUUID } from 'node:crypto';
import {
  ACTION_FOR_DECISION,
  type ActionType,
  type CaseStatus,
  type ExecutedAction,
  type OnboardingCase,
} from '@boit/shared';
import type { AuditLog } from '../audit/auditLog.ts';
import type { CaseRepository } from '../db/caseRepository.ts';
import type { Db } from '../db/database.ts';
import type { RunRecord, RunRepository } from '../db/runRepository.ts';
import { AppError } from '../errors.ts';

const EFFECTS: Record<ActionType, { caseStatus: CaseStatus; detail: string }> = {
  OPEN_ACCOUNT: { caseStatus: 'APPROVED', detail: 'Simulated: account opened' },
  DECLINE_APPLICATION: { caseStatus: 'REJECTED', detail: 'Simulated: application declined' },
  ROUTE_TO_MANUAL_REVIEW: { caseStatus: 'REFERRED', detail: 'Simulated: case placed in the manual review queue' },
};

/**
 * The only code that changes anything outside a review. Agents have no reference to it and no tool
 * that reaches it. It is not handed a decision either: it looks up the recorded authorisation and
 * works out the action from that, so a recommendation on its own can never cause one.
 */
export class ActionService {
  private readonly db: Db;
  private readonly runs: RunRepository;
  private readonly cases: CaseRepository;
  private readonly audit: AuditLog;

  constructor(db: Db, runs: RunRepository, cases: CaseRepository, audit: AuditLog) {
    this.db = db;
    this.runs = runs;
    this.cases = cases;
    this.audit = audit;
  }

  execute(runId: string): void {
    const run = this.runs.get(runId);
    const { type, authorisedBy, ref } = this.authorise(run);
    checkPreconditions(type, this.cases.get(run.caseId).payload);

    const effect = EFFECTS[type];
    // run_id is unique in this table, so a repeat fails instead of acting twice.
    this.db
      .prepare(
        `INSERT INTO actions (id, run_id, case_id, type, authorised_by, authorisation_ref, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(randomUUID(), runId, run.caseId, type, authorisedBy, ref, effect.detail, new Date().toISOString());
    this.cases.setStatus(run.caseId, effect.caseStatus);
    this.audit.append(runId, {
      actorType: 'ACTION',
      actor: 'action-service',
      type: 'ACTION_EXECUTED',
      message: effect.detail,
      data: { action: type, authorisedBy, authorisationRef: ref },
    });
  }

  get(runId: string): ExecutedAction | null {
    const row = this.db.prepare('SELECT * FROM actions WHERE run_id = ?').get(runId) as
      | {
          id: string;
          type: ActionType;
          authorised_by: 'HUMAN' | 'POLICY';
          authorisation_ref: string;
          detail: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      type: row.type,
      authorisedBy: row.authorised_by,
      authorisationRef: row.authorisation_ref,
      detail: row.detail,
      createdAt: row.created_at,
    };
  }

  private authorise(run: RunRecord): { type: ActionType; authorisedBy: 'HUMAN' | 'POLICY'; ref: string } {
    const human = this.runs.decision(run.id);
    if (human) return { type: ACTION_FOR_DECISION[human.decision], authorisedBy: 'HUMAN', ref: human.id };

    const byPolicy =
      run.autonomyMode === 'HUMAN_ON_EXCEPTION' &&
      run.gate?.result === 'AUTO_AUTHORISED' &&
      run.state.finalRecommendation?.decision === 'APPROVE';
    if (byPolicy && run.gate) return { type: 'OPEN_ACCOUNT', authorisedBy: 'POLICY', ref: run.gate.policyVersion };

    throw new AppError(403, 'NOT_AUTHORISED', 'No authorisation is recorded for this run');
  }
}

/** Limits that hold whoever gave the authorisation. */
function checkPreconditions(type: ActionType, payload: OnboardingCase): void {
  if (type === 'OPEN_ACCOUNT' && payload.riskIndicators.sanctionsScreening === 'CONFIRMED_MATCH') {
    throw new AppError(
      422,
      'ACTION_BLOCKED',
      'An account cannot be opened while a confirmed sanctions match is on the case. No approval overrides this.',
    );
  }
}
