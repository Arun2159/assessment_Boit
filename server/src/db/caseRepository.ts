import { randomUUID } from 'node:crypto';
import type { CaseSource, CaseStatus, CaseSummary, OnboardingCase, RunStatus } from '@boit/shared';
import { conflict, notFound } from '../errors.ts';
import type { Db } from './database.ts';

interface Row {
  id: string;
  reference: string;
  applicant_name: string;
  source: CaseSource;
  status: CaseStatus;
  payload: string;
  created_at: string;
  latest_run_status: RunStatus | null;
}

const SELECT = `
  SELECT c.*, (
    SELECT r.status FROM workflow_runs r WHERE r.case_id = c.id ORDER BY r.started_at DESC, r.rowid DESC LIMIT 1
  ) AS latest_run_status
  FROM cases c`;

export class CaseRepository {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  create(payload: OnboardingCase, source: CaseSource): CaseSummary {
    const existing = this.db.prepare('SELECT 1 FROM cases WHERE reference = ?').get(payload.reference);
    if (existing) throw conflict(`A case with reference ${payload.reference} already exists`);

    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO cases (id, reference, applicant_name, source, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, payload.reference, payload.customer.fullName, source, JSON.stringify(payload), new Date().toISOString());
    return this.get(id).summary;
  }

  /** Newest first for cases people added, then the samples in their own order. */
  list(): CaseSummary[] {
    const rows = this.db
      .prepare(`${SELECT} ORDER BY c.source = 'SEED', CASE WHEN c.source <> 'SEED' THEN c.created_at END DESC, c.reference`)
      .all() as unknown as Row[];
    return rows.map(toSummary);
  }

  get(id: string): { summary: CaseSummary; payload: OnboardingCase } {
    const row = this.db.prepare(`${SELECT} WHERE c.id = ?`).get(id) as unknown as Row | undefined;
    if (!row) throw notFound('Case');
    return { summary: toSummary(row), payload: JSON.parse(row.payload) as OnboardingCase };
  }

  setStatus(id: string, status: CaseStatus): void {
    this.db.prepare('UPDATE cases SET status = ? WHERE id = ?').run(status, id);
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM cases').get() as { n: number }).n;
  }
}

function toSummary(row: Row): CaseSummary {
  return {
    id: row.id,
    reference: row.reference,
    applicantName: row.applicant_name,
    source: row.source,
    status: row.status,
    latestRunStatus: row.latest_run_status,
    createdAt: row.created_at,
  };
}
