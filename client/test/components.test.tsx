import type { AgentExecution, RunDetail } from '@boit/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { seedCase, testApp } from '../../server/test/helpers.ts';
import { ApiError, api, messageOf } from '../src/api.ts';
import { AgentDetail } from '../src/components/AgentDetail.tsx';
import { AgentFlow } from '../src/components/AgentFlow.tsx';
import { CaseFile } from '../src/components/CaseFile.tsx';
import { Outcome } from '../src/components/Outcome.tsx';
import { Trace } from '../src/components/Trace.tsx';

/** States a healthy server never holds for long, made by changing a real run. */
let finished: RunDetail;
beforeAll(async () => {
  finished = await testApp().review('SYN-1001');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const run = (change: (r: RunDetail) => void = () => {}): RunDetail => {
  const copy = structuredClone(finished);
  change(copy);
  return copy;
};
const execution = (r: RunDetail, agentId: string) => r.executions.find((e) => e.agentId === agentId) as AgentExecution;
const node = (r: RunDetail, name: RegExp) => {
  render(<AgentFlow run={r} selected={null} onSelect={() => {}} />);
  return screen.getByRole('button', { name }).textContent;
};
const answer = (status: number, body: string) =>
  vi.stubGlobal('fetch', async () => new Response(body, { status }));

describe('workflow diagram while agents work', () => {
  const working = (change: (r: RunDetail) => void) =>
    run((r) => {
      Object.assign(r, { status: 'RUNNING', gate: null, action: null });
      delete r.state.results['risk-indicator'];
      change(r);
    });

  it('shows an agent at work, one waiting for its inputs, and nothing decided', () => {
    const r = working((it) => {
      execution(it, 'risk-indicator').status = 'RUNNING';
      it.executions = it.executions.filter((e) => e.agentId !== 'recommendation');
      delete it.state.results.recommendation;
    });
    expect(node(r, /Risk Indicator/)).toContain('Working');
    expect(screen.getByRole('button', { name: /Recommendation/ }).textContent).toContain('For its inputs');
    expect(screen.getByText('For a recommendation')).toBeTruthy();
    expect(screen.getByText('None taken')).toBeTruthy();
  });

  it('shows a retry while there is still one to come', () => {
    const r = working((it) => Object.assign(execution(it, 'risk-indicator'), { status: 'FAILED', error: 'No answer' }));
    expect(node(r, /Risk Indicator/)).toContain('RetryingNo answer');
  });
});

describe('outcome', () => {
  const show = (r: RunDetail) => render(<Outcome run={r} onDecided={() => {}} onRefused={() => {}} />);

  it('says that nothing was done when the review itself broke', () => {
    show(run((r) => Object.assign(r, { status: 'FAILED', action: null, gate: null, state: { ...r.state, finalRecommendation: null } })));
    expect(screen.getByRole('alert').textContent).toContain('No action was taken');
  });

  it('credits the policy when no person was involved', () => {
    show(run());
    expect(screen.getByText(/Authorised by autonomy-policy@1/)).toBeTruthy();
  });

  it('will not submit without a choice', async () => {
    const user = userEvent.setup();
    show(run((r) => Object.assign(r, { status: 'AWAITING_HUMAN', action: null })));
    await user.type(screen.getByLabelText('Your name'), 'Test Reviewer');
    await user.click(screen.getByRole('button', { name: 'Record decision and act' }));
    expect(screen.getByRole('alert').textContent).toBe('Choose a decision');
  });
});

describe('trace', () => {
  it('says where a changed record breaks', async () => {
    answer(200, JSON.stringify({ valid: false, events: 14, firstBrokenSeq: 5 }));
    render(<Trace run={run()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Check integrity' }));
    expect((await screen.findByRole('status')).textContent).toBe('Broken at event 5: the record was changed');
  });

  it('shows text from a case as text, never as markup', () => {
    render(<Trace run={run((r) => (r.events[0]!.message = '<img src=x onerror=alert(1)>'))} />);
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('agent detail', () => {
  it('explains a failed attempt, and an agent that never ran', () => {
    const agent = { id: 'risk-indicator', name: 'Risk Indicator Agent', role: 'R', goal: 'G', dependsOn: [], tools: [] } as const;
    const props = { agent: { ...agent, dependsOn: [], tools: [] }, onClose: () => {} };
    render(<AgentDetail {...props} run={run((r) => Object.assign(execution(r, 'risk-indicator'), { status: 'FAILED', errorKind: 'TIMEOUT', error: 'No answer within 50 ms' }))} />);
    expect(screen.getByText('Timed out')).toBeTruthy();
    expect(screen.getByText('No answer within 50 ms')).toBeTruthy();
    cleanup();
    render(<AgentDetail {...props} run={run((r) => Object.assign(r, { executions: [], state: { ...r.state, results: {} } }))} />);
    expect(screen.getByText('This agent has not run.')).toBeTruthy();
  });
});

describe('case file', () => {
  it('does not claim that a document without an expiry date never expires', () => {
    const payload = seedCase('SYN-1008');
    delete payload.documents[0]?.expiryDate;
    render(<CaseFile payload={payload} />);
    expect(screen.queryByText('Does not expire')).toBeNull();
    expect(screen.getByText('Nothing could be read')).toBeTruthy();
  });
});

describe('talking to the server', () => {
  it('passes on what the server says, with its details', async () => {
    const details = [{ path: 'case.reference', message: 'Taken' }];
    answer(409, JSON.stringify({ error: { code: 'CONFLICT', message: 'Already exists', details } }));
    const error = await api.cases().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'CONFLICT', message: 'Already exists', details });
  });

  it('copes with an answer that is not JSON', async () => {
    answer(502, '<html>Bad gateway</html>');
    await expect(api.cases()).rejects.toThrow('The server answered 502');
    expect(messageOf('odd')).toBe('Something went wrong');
  });
});
