import { createHash } from 'node:crypto';
import type { AuditEvent, AuditVerification } from '@boit/shared';
import type { Db } from '../db/database.ts';

type NewEvent = Pick<AuditEvent, 'actorType' | 'actor' | 'type' | 'message'> & { data?: unknown };

interface Row {
  run_seq: number;
  at: string;
  actor_type: string;
  actor: string;
  type: string;
  message: string;
  data: string;
  prev_hash: string;
  hash: string;
}

const GENESIS = '0'.repeat(64);

/**
 * Append-only record of a run. Each event's hash covers its own content and the previous hash, so
 * editing, removing or reordering an event breaks every later link. Triggers in schema.sql also
 * reject UPDATE and DELETE.
 */
export class AuditLog {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  append(runId: string, event: NewEvent): void {
    const last = this.db
      .prepare('SELECT run_seq, hash FROM audit_events WHERE run_id = ? ORDER BY run_seq DESC LIMIT 1')
      .get(runId) as Pick<Row, 'run_seq' | 'hash'> | undefined;

    const row: Omit<Row, 'hash'> = {
      run_seq: (last?.run_seq ?? 0) + 1,
      at: new Date().toISOString(),
      actor_type: event.actorType,
      actor: event.actor,
      type: event.type,
      message: event.message,
      data: JSON.stringify(event.data ?? {}),
      prev_hash: last?.hash ?? GENESIS,
    };

    this.db
      .prepare(
        `INSERT INTO audit_events (run_id, run_seq, at, actor_type, actor, type, message, data, prev_hash, hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runId,
        row.run_seq,
        row.at,
        row.actor_type,
        row.actor,
        row.type,
        row.message,
        row.data,
        row.prev_hash,
        hashEvent(runId, row),
      );
  }

  list(runId: string): AuditEvent[] {
    return this.rows(runId).map((row) => ({
      runSeq: row.run_seq,
      at: row.at,
      actorType: row.actor_type as AuditEvent['actorType'],
      actor: row.actor,
      type: row.type,
      message: row.message,
      data: JSON.parse(row.data) as unknown,
      prevHash: row.prev_hash,
      hash: row.hash,
    }));
  }

  verify(runId: string): AuditVerification {
    const rows = this.rows(runId);
    let previous = GENESIS;
    for (const [index, row] of rows.entries()) {
      const intact = row.run_seq === index + 1 && row.prev_hash === previous && row.hash === hashEvent(runId, row);
      if (!intact) return { valid: false, events: rows.length, firstBrokenSeq: row.run_seq };
      previous = row.hash;
    }
    return { valid: true, events: rows.length, firstBrokenSeq: null };
  }

  private rows(runId: string): Row[] {
    return this.db
      .prepare('SELECT * FROM audit_events WHERE run_id = ? ORDER BY run_seq')
      .all(runId) as unknown as Row[];
  }
}

function hashEvent(runId: string, row: Omit<Row, 'hash'>): string {
  const content = [
    row.prev_hash,
    runId,
    row.run_seq,
    row.at,
    row.actor_type,
    row.actor,
    row.type,
    row.message,
    row.data,
  ];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}
