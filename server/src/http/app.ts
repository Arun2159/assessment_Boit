import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  type ApiErrorBody,
  type AuditVerification,
  type AutonomyMetrics,
  type CaseDetail,
  CaseSource,
  type CaseSummary,
  DecisionRequest,
  type MetaResponse,
  OnboardingCase,
  type RunDetail,
  type RunSummary,
  StartRunRequest,
} from '@boit/shared';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { describeAgents } from '../agents/registry.ts';
import type { Container } from '../container.ts';
import type { RunRecord } from '../db/runRepository.ts';
import { AppError, notFound } from '../errors.ts';
import { POLICY_VERSION } from '../policy/autonomyPolicy.ts';
import { measureAutonomy } from '../policy/metrics.ts';

const clientBuild = fileURLToPath(new URL('../../../client/dist/', import.meta.url));

const CreateCaseRequest = z.object({
  source: CaseSource.exclude(['SEED']).default('FORM'),
  case: OnboardingCase,
});

export function createApp({ config, cases, runs, audit, actions, orchestrator, provider }: Container) {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  const api = express.Router();
  api.use(express.json({ limit: '200kb' }));

  api.get('/health', (_req, res: Response<{ status: 'ok' }>) => {
    res.json({ status: 'ok' });
  });

  api.get('/meta', (_req, res: Response<MetaResponse>) => {
    res.json({
      provider: provider.name,
      model: provider.model,
      policyVersion: POLICY_VERSION,
      killSwitch: config.autonomy.killSwitch,
      faultInjectionAllowed: config.allowFaultInjection,
      agents: describeAgents(),
    });
  });

  api.get('/metrics', (_req, res: Response<AutonomyMetrics>) => {
    res.json(measureAutonomy(runs));
  });

  api.get('/cases', (_req, res: Response<CaseSummary[]>) => {
    res.json(cases.list());
  });

  api.post('/cases', (req, res: Response<CaseSummary>) => {
    const body = parse(CreateCaseRequest, req.body);
    res.status(201).json(cases.create(body.case, body.source));
  });

  api.get('/cases/:id', (req, res: Response<CaseDetail>) => {
    const { summary, payload } = cases.get(req.params.id);
    res.json({ ...summary, payload, runs: runs.listForCase(summary.id).map(toRunSummary) });
  });

  api.post('/cases/:id/runs', (req, res: Response<RunSummary>) => {
    const body = parse(StartRunRequest, req.body);
    res.status(202).json(toRunSummary(orchestrator.start(req.params.id, body.autonomyMode, body.fault)));
  });

  const runDetail = (id: string): RunDetail => {
    const run = runs.get(id);
    return {
      ...toRunSummary(run),
      provider: run.provider,
      fault: run.fault,
      state: run.state,
      gate: run.gate,
      terminationReason: run.terminationReason,
      executions: runs.executions(id),
      events: audit.list(id),
      decision: runs.decision(id),
      action: actions.get(id),
    };
  };

  api.get('/runs/:id', (req, res: Response<RunDetail>) => {
    res.json(runDetail(req.params.id));
  });

  api.post('/runs/:id/decision', (req, res: Response<RunDetail>) => {
    orchestrator.decide(req.params.id, parse(DecisionRequest, req.body));
    res.json(runDetail(req.params.id));
  });

  api.get('/runs/:id/audit/verify', (req, res: Response<AuditVerification>) => {
    runs.get(req.params.id);
    res.json(audit.verify(req.params.id));
  });

  api.use(() => {
    throw notFound('Endpoint');
  });
  app.use('/api', api);

  // After `npm run build`, one process serves the whole application.
  if (existsSync(clientBuild)) app.use(express.static(clientBuild));

  app.use(handleError);
  return app;
}

function toRunSummary({ id, caseId, autonomyMode, status, startedAt, finishedAt }: RunRecord): RunSummary {
  return { id, caseId, autonomyMode, status, startedAt, finishedAt };
}

function parse<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  throw new AppError(
    400,
    'INVALID_REQUEST',
    'Some fields need attention',
    result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  );
}

function handleError(error: unknown, _req: Request, res: Response<ApiErrorBody>, _next: NextFunction): void {
  if (error instanceof AppError) {
    const { status, code, message, details } = error;
    res.status(status).json({ error: { code, message, ...(details && { details }) } });
    return;
  }
  const status = (error as { status?: unknown }).status;
  if (status === 400) {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: 'The request body is not valid JSON' } });
    return;
  }
  if (status === 413) {
    res.status(413).json({ error: { code: 'TOO_LARGE', message: 'The request is larger than 200 KB' } });
    return;
  }
  console.error('Unhandled error', error);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on the server' } });
}
