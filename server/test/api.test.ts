import type { ApiErrorBody, CaseDetail, CaseSummary, MetaResponse, RunDetail } from '@boit/shared';
import { describe, expect, it, vi } from 'vitest';
import { seedCase, testApp } from './helpers.ts';

const newCase = () => ({ ...seedCase('SYN-1001'), reference: 'NEW-2001' });

describe('cases', () => {
  it('lists the synthetic cases', async () => {
    const { body } = await testApp().http.get('/api/cases').expect(200);
    expect(body as CaseSummary[]).toHaveLength(8);
  });

  it('creates a case and returns it', async () => {
    const { http } = testApp();
    const created = await http.post('/api/cases').send({ source: 'UPLOAD', case: newCase() }).expect(201);
    const { id } = created.body as CaseSummary;
    const { body } = await http.get(`/api/cases/${id}`).expect(200);
    expect(body as CaseDetail).toMatchObject({ reference: 'NEW-2001', source: 'UPLOAD', status: 'OPEN', runs: [] });
  });

  it('names each field that is wrong', async () => {
    const bad = newCase();
    bad.customer.email = 'nope';
    bad.address.country = 'Britain';
    const { body } = await testApp().http.post('/api/cases').send({ case: bad }).expect(400);
    expect((body as ApiErrorBody).error.details?.map((d) => d.path)).toEqual(['case.customer.email', 'case.address.country']);
  });

  it('refuses a case that is not marked synthetic', async () => {
    const { synthetic: _synthetic, ...unmarked } = newCase();
    const { body } = await testApp().http.post('/api/cases').send({ case: unmarked }).expect(400);
    expect((body as ApiErrorBody).error.details?.[0]?.message).toContain('Only synthetic cases');
  });

  it('refuses a duplicate reference, malformed JSON and unknown ids', async () => {
    const { http } = testApp();
    await http.post('/api/cases').send({ case: seedCase('SYN-1001') }).expect(409);
    await http.post('/api/cases').set('Content-Type', 'application/json').send('{oops').expect(400);
    await http.get('/api/cases/nope').expect(404);
    await http.get('/api/runs/nope').expect(404);
    await http.get('/api/nope').expect(404);
  });
});

describe('requests that should not work', () => {
  it('refuses a body over 200 KB, and one with no JSON at all', async () => {
    const { http } = testApp();
    const { body } = await http.post('/api/cases').send({ case: { ...newCase(), applicantNotes: 'x'.repeat(210_000) } }).expect(413);
    expect((body as ApiErrorBody).error.code).toBe('TOO_LARGE');
    await http.post('/api/cases').expect(400);
  });

  it('refuses an unknown mode, fault or decision, and a reviewer without a name', async () => {
    const app = testApp();
    const runs = `/api/cases/${app.caseId('SYN-1002')}/runs`;
    await app.http.post(runs).send({ autonomyMode: 'FULL_AUTO' }).expect(400);
    await app.http.post(runs).send({ autonomyMode: 'HUMAN_ON_EXCEPTION', fault: { agentId: 'x', kind: 'y' } }).expect(400);
    await app.http.post('/api/cases/nope/runs').send({ autonomyMode: 'HUMAN_ON_EXCEPTION' }).expect(404);

    const run = await app.review('SYN-1002');
    const decision = `/api/runs/${run.id}/decision`;
    await app.http.post(decision).send({ decision: 'MAYBE', reviewer: 'Test Reviewer' }).expect(400);
    await app.http.post(decision).send({ decision: 'REFER', reviewer: ' ' }).expect(400);
    await app.http.post('/api/runs/nope/decision').send({ decision: 'REFER', reviewer: 'Test Reviewer' }).expect(404);
    expect((await app.detail(run.id)).status).toBe('AWAITING_HUMAN');
  });

  it('ignores a source that claims to be a sample', async () => {
    await testApp().http.post('/api/cases').send({ source: 'SEED', case: newCase() }).expect(400);
  });

  it('stores hostile text as text', async () => {
    const { http } = testApp();
    const hostile = newCase();
    hostile.customer.fullName = `Robert'); DROP TABLE cases;--`;
    const created = await http.post('/api/cases').send({ case: hostile }).expect(201);
    expect((created.body as CaseSummary).applicantName).toBe(hostile.customer.fullName);
    expect((await http.get('/api/cases').expect(200)).body).toHaveLength(9);
  });

  it('hides the details of an unexpected error', async () => {
    const { http, container } = testApp();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(container.cases, 'list').mockImplementation(() => {
      throw new Error('table cases is locked at C:/secret');
    });
    const { body } = await http.get('/api/cases').expect(500);
    expect(body).toEqual({ error: { code: 'INTERNAL', message: 'Something went wrong on the server' } });
    expect(log).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('sends protective headers, and does not say what it runs on', async () => {
    const { headers } = await testApp().http.get('/api/health').expect(200);
    expect(headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
    expect(headers).not.toHaveProperty('x-powered-by');
  });
});

describe('runs and decisions', () => {
  it('carries out a decision once', async () => {
    const app = testApp();
    const run = await app.review('SYN-1002');
    const url = `/api/runs/${run.id}/decision`;
    const { body } = await app.http.post(url).send({ decision: 'REFER', reviewer: 'Test Reviewer' }).expect(200);

    expect(body as RunDetail).toMatchObject({
      status: 'COMPLETED',
      terminationReason: 'HUMAN_DECIDED',
      decision: { decision: 'REFER', agreesWithAi: true },
      action: { type: 'ROUTE_TO_MANUAL_REVIEW', authorisedBy: 'HUMAN' },
    });
    await app.http.post(url).send({ decision: 'APPROVE', reviewer: 'Test Reviewer', comment: 'x' }).expect(409);
  });

  it('asks for a reason when a person departs from the recommendation', async () => {
    const app = testApp();
    const run = await app.review('SYN-1002');
    const url = `/api/runs/${run.id}/decision`;
    const { body } = await app.http.post(url).send({ decision: 'APPROVE', reviewer: 'Test Reviewer' }).expect(422);
    expect((body as ApiErrorBody).error.code).toBe('COMMENT_REQUIRED');
    await app.http.post(url).send({ decision: 'APPROVE', reviewer: 'Test Reviewer', comment: 'Seen in branch' }).expect(200);
  });

  it('replaces a waiting run, and closes a decided case to further reviews', async () => {
    const app = testApp();
    const first = await app.review('SYN-1001', 'HUMAN_APPROVAL_REQUIRED');
    const second = await app.review('SYN-1001', 'HUMAN_ON_EXCEPTION');
    expect(second.status).toBe('COMPLETED');
    expect(await app.detail(first.id)).toMatchObject({ status: 'CANCELLED', terminationReason: 'SUPERSEDED' });
    await app.http
      .post(`/api/cases/${app.caseId('SYN-1001')}/runs`)
      .send({ autonomyMode: 'HUMAN_ON_EXCEPTION' })
      .expect(409);
  });

  it('does not start a second review while one is running', async () => {
    const app = testApp({ MOCK_LATENCY_MS: '20' });
    const url = `/api/cases/${app.caseId('SYN-1001')}/runs`;
    const started = await app.http.post(url).send({ autonomyMode: 'HUMAN_ON_EXCEPTION' }).expect(202);
    await app.http.post(url).send({ autonomyMode: 'HUMAN_ON_EXCEPTION' }).expect(409);
    await app.container.orchestrator.settled((started.body as { id: string }).id);
  });

  it('refuses simulated faults when they are switched off', async () => {
    const app = testApp({ ALLOW_FAULT_INJECTION: 'false' });
    await app.http
      .post(`/api/cases/${app.caseId('SYN-1001')}/runs`)
      .send({ autonomyMode: 'HUMAN_ON_EXCEPTION', fault: { agentId: 'recommendation', kind: 'TRANSIENT_ERROR' } })
      .expect(403);
  });

  it('accepts only one of two decisions sent at the same moment', async () => {
    const app = testApp();
    const run = await app.review('SYN-1002');
    const send = (reviewer: string) => app.http.post(`/api/runs/${run.id}/decision`).send({ decision: 'REFER', reviewer });
    const answers = await Promise.all([send('First Person'), send('Second Person')]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await app.detail(run.id)).events.filter((e) => e.type === 'ACTION_EXECUTED')).toHaveLength(1);
  });

  it('checks the audit trail on request', async () => {
    const app = testApp();
    const run = await app.review('SYN-1001');
    const { body } = await app.http.get(`/api/runs/${run.id}/audit/verify`).expect(200);
    expect(body).toEqual({ valid: true, events: run.events.length, firstBrokenSeq: null });
    await app.http.get('/api/runs/nope/audit/verify').expect(404);
  });

  it('describes every agent, with its goal and tools', async () => {
    const { body } = await testApp().http.get('/api/meta').expect(200);
    const { agents } = body as MetaResponse;
    expect(agents).toHaveLength(4);
    expect(agents.every((a) => a.goal && a.role && a.tools.length > 0)).toBe(true);
  });
});
