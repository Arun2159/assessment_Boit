import type {
  ApiErrorBody,
  AuditVerification,
  AutonomyMetrics,
  CaseDetail,
  CaseSummary,
  DecisionRequest,
  MetaResponse,
  OnboardingCase,
  RunDetail,
  RunSummary,
  StartRunRequest,
} from '@boit/shared';

export class ApiError extends Error {
  readonly code: string;
  readonly details: { path: string; message: string }[];

  constructor({ code, message, details }: ApiErrorBody['error']) {
    super(message);
    this.code = code;
    this.details = details ?? [];
  }
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...(body !== undefined && {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
  } catch {
    throw new ApiError({ code: 'OFFLINE', message: 'The server cannot be reached. Check that it is running.' });
  }
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = (payload as ApiErrorBody | null)?.error;
    throw new ApiError(error ?? { code: 'UNKNOWN', message: `The server answered ${response.status}. Is the API running?` });
  }
  return payload as T;
}

export const api = {
  meta: () => call<MetaResponse>('/meta'),
  metrics: () => call<AutonomyMetrics>('/metrics'),
  cases: () => call<CaseSummary[]>('/cases'),
  case: (id: string) => call<CaseDetail>(`/cases/${id}`),
  createCase: (payload: OnboardingCase, source: 'FORM' | 'UPLOAD') =>
    call<CaseSummary>('/cases', { source, case: payload }),
  startRun: (caseId: string, request: StartRunRequest) => call<RunSummary>(`/cases/${caseId}/runs`, request),
  run: (id: string) => call<RunDetail>(`/runs/${id}`),
  decide: (id: string, decision: DecisionRequest) => call<RunDetail>(`/runs/${id}/decision`, decision),
  verifyAudit: (id: string) => call<AuditVerification>(`/runs/${id}/audit/verify`),
};

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong';
