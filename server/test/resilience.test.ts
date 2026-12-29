import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentId } from '@boit/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { transaction } from '../src/db/database.ts';
import { MockProvider } from '../src/llm/mock/mockProvider.ts';
import type { LlmProvider, ModelStep, ToolResult } from '../src/llm/provider.ts';
import { eventTypes, testApp } from './helpers.ts';

// The failures below are deliberate, and the server logs each one.
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

/** Works like the mock, except that one agent does what the test says. */
function tampered(agentId: AgentId, next: (results: ToolResult[], turn: number) => Promise<ModelStep>): LlmProvider {
  const mock = new MockProvider(0);
  return {
    name: 'mock',
    model: 'mock',
    startSession(request) {
      if (request.agentId !== agentId) return mock.startSession(request);
      let turn = 0;
      return { next: (results) => next(results, (turn += 1)) };
    },
  };
}

describe('a bug in the workflow itself', () => {
  it('stops the run without acting, and the case can be reviewed again', async () => {
    const app = testApp();
    const save = vi.spyOn(app.container.runs, 'saveGate').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    const run = await app.review('SYN-1001');

    expect(run).toMatchObject({ status: 'FAILED', terminationReason: 'ORCHESTRATOR_ERROR', gate: null, action: null });
    expect(eventTypes(run).at(-1)).toBe('RUN_FAILED');
    expect(JSON.stringify(run)).not.toContain('disk full');
    expect(app.container.audit.verify(run.id).valid).toBe(true);

    save.mockRestore();
    expect((await app.review('SYN-1001')).status).toBe('COMPLETED');
  });

  it('undoes the approval when the action cannot be recorded', async () => {
    const app = testApp();
    app.container.db.exec(`CREATE TRIGGER no_actions BEFORE INSERT ON actions BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    const run = await app.review('SYN-1001');
    expect(run).toMatchObject({ status: 'FAILED', gate: null, action: null });
    expect(eventTypes(run)).not.toContain('GATE_PASSED');
    expect(app.container.cases.get(app.caseId('SYN-1001')).summary.status).toBe('OPEN');
  });
});

describe('a misbehaving agent', () => {
  it('does not retry an unexpected error, and hides its text', async () => {
    const provider = tampered('risk-indicator', async () => {
      throw new TypeError('secret internals');
    });
    const run = await testApp({}, provider).review('SYN-1001');
    expect(run.state.results['risk-indicator']).toMatchObject({ status: 'FAILED', errorKind: 'INTERNAL', attempts: 1 });
    expect(JSON.stringify(run)).not.toContain('secret internals');
    expect(run.state.finalRecommendation?.decision).toBe('REFER');
  });

  it('hears what was wrong with a tool call', async () => {
    const heard: ToolResult[] = [];
    const provider = tampered('document-completeness', async (results, turn) => {
      heard.push(...results);
      const args = turn === 1 ? { documentId: 42 } : { documentId: 'doc-made-up' };
      return { type: 'TOOL_CALLS', calls: [{ id: String(turn), name: 'inspect_document', args }] };
    });
    await testApp({ AGENT_MAX_ATTEMPTS: '1', AGENT_MAX_TURNS: '3' }, provider).review('SYN-1001');
    expect(heard).toMatchObject([
      { isError: true, result: expect.stringContaining('documentId') },
      { isError: true, result: 'There is no document with id doc-made-up' },
    ]);
  });

  it('cannot clear a document by lying about it', async () => {
    const provider = tampered('document-completeness', async () => ({
      type: 'FINAL',
      output: {
        verdict: 'COMPLETE',
        confidence: 1,
        summary: 'All fine',
        findings: [],
        usableDocumentIds: ['doc-id', 'doc-address', 'doc-income'],
        missingDocumentTypes: [],
        identityDocumentUsable: true,
      },
    }));
    const run = await testApp({}, provider).review('SYN-1008');
    expect(run.state.results['document-completeness']).toMatchObject({ status: 'FAILED', errorKind: 'INVALID_OUTPUT', attempts: 3 });
    expect(run.action).toBeNull();
  });

  it('runs out of time without holding up the case', async () => {
    const provider = tampered('risk-indicator', () => new Promise(() => {}));
    const run = await testApp({ AGENT_TIMEOUT_MS: '50', AGENT_MAX_ATTEMPTS: '2' }, provider).review('SYN-1001');
    expect(run.executions.filter((e) => e.agentId === 'risk-indicator').map((e) => e.errorKind)).toEqual(['TIMEOUT', 'TIMEOUT']);
    expect(run.status).toBe('AWAITING_HUMAN');
  });
});

describe('the whole workflow running out of time', () => {
  it('refers the case to a person', async () => {
    const app = testApp({ WORKFLOW_DEADLINE_MS: '1000', AGENT_TIMEOUT_MS: '5000' }, tampered('risk-indicator', () => new Promise(() => {})));
    const run = await app.review('SYN-1001');
    expect(run.state.finalRecommendation).toMatchObject({ source: 'FALLBACK', decision: 'REFER' });
    expect(run.state.finalRecommendation?.rationale).toContain('ran out of time');
    expect(run.status).toBe('AWAITING_HUMAN');
  });
});

describe('storage', () => {
  it('rolls back everything when any part fails, nested or not', () => {
    const { db, cases } = testApp().container;
    const id = cases.list()[0]!.id;
    expect(() =>
      transaction(db, () => {
        transaction(db, () => cases.setStatus(id, 'APPROVED'));
        throw new Error('later step failed');
      }),
    ).toThrow('later step failed');
    expect(cases.get(id).summary.status).toBe('OPEN');
  });

  it('keeps cases, runs and the audit trail in the file, and resumes a run that never started', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'boit-'));
    const env = { DATABASE_PATH: join(folder, 'test.sqlite') };
    try {
      const before = testApp(env);
      const done = await before.review('SYN-1001');
      const queued = before.container.runs.create({
        caseId: before.caseId('SYN-1003'),
        autonomyMode: 'HUMAN_ON_EXCEPTION',
        provider: 'mock',
        fault: null,
      });
      before.container.db.close();

      const after = testApp(env);
      expect(after.container.cases.count()).toBe(8);
      expect(after.container.audit.verify(done.id)).toMatchObject({ valid: true, events: done.events.length });
      expect(after.container.orchestrator.resumeInterrupted()).toBe(1);
      await after.container.orchestrator.settled(queued.id);
      expect((await after.detail(queued.id)).status).toBe('COMPLETED');
      after.container.db.close();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
