import type { ApiErrorBody, CaseDetail, CaseSummary, MetaResponse, RunDetail } from '@boit/shared';
import { describe, expect, it } from 'vitest';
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

  it('describes every agent, with its goal and tools', async () => {
    const { body } = await testApp().http.get('/api/meta').expect(200);
    const { agents } = body as MetaResponse;
    expect(agents).toHaveLength(4);
    expect(agents.every((a) => a.goal && a.role && a.tools.length > 0)).toBe(true);
  });
});
