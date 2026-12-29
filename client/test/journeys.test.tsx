import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { node, openApp, region } from './support.tsx';

describe('choosing a case', () => {
  it('starts with the agents explained and every sample listed', async () => {
    await openApp();
    expect(await screen.findByText('Choose a case to review')).toBeTruthy();
    expect(within(screen.getByRole('main')).getAllByRole('listitem')).toHaveLength(4);
    const list = screen.getByRole('complementary', { name: 'Cases' });
    expect(await within(list).findAllByRole('link')).toHaveLength(8);
  });

  it('shows the whole case file before any review', async () => {
    const { openCase } = await openApp();
    await openCase('SYN-1001');
    const file = screen.getByRole('tabpanel');
    for (const text of ['Amelia Hartwell', 'SYN4471902', '14 Larkfield Terrace, Exampleton, EX1 4AB, GB', 'Fernbank Design Ltd', 'utility-bill.pdf', '£3,200']) {
      expect(within(file).getByText(text)).toBeTruthy();
    }
    expect(screen.queryByRole('tab', { name: 'Agent findings' })).toBeNull();
  });

  it('says so when a linked case does not exist', async () => {
    await openApp({ hash: '#/cases/nope' });
    expect((await screen.findByRole('alert')).textContent).toContain('Case was not found');
  });
});

describe('human review only on exception', () => {
  it('finishes a clean case without a person, and closes it', async () => {
    const { openCase, startReview } = await openApp();
    await openCase('SYN-1001');
    await startReview({ onException: true });

    const outcome = await region('Outcome');
    expect(await within(outcome).findByText('Account opened')).toBeTruthy();
    expect(within(outcome).getByText('Policy checks (9 of 9 passed)')).toBeTruthy();
    expect(within(outcome).queryByText('Your decision is needed')).toBeNull();
    expect(await screen.findByText(/This case is closed/)).toBeTruthy();
    const link = await screen.findByRole('link', { name: /SYN-1001/ });
    await waitFor(() => expect(link.textContent).toContain('Approved'));
  });

  it('still asks a person about anything that is not clean, and says why', async () => {
    const { openCase, startReview } = await openApp();
    await openCase('SYN-1004');
    await startReview({ onException: true });
    const outcome = await region('Outcome');
    expect(within(outcome).getByRole('heading', { name: 'Refer for manual review' })).toBeTruthy();
    expect(await within(outcome).findByText('Your decision is needed')).toBeTruthy();
    expect(within(outcome).getAllByText(/politically exposed/i).length).toBeGreaterThan(0);
    expect((await node(/Risk Indicator Agent/)).textContent).toContain('High risk');
  });
});

describe('human approval required', () => {
  it('waits, then does what the person decided and records it', async () => {
    const { openCase, startReview, decide, user } = await openApp();
    await openCase('SYN-1001');
    await startReview();
    expect(await screen.findByText('Your decision is needed')).toBeTruthy();
    expect(screen.queryByText('Account opened')).toBeNull();

    await decide(/^Approve/);
    expect(await screen.findByText('Account opened', { selector: '.final-action' })).toBeTruthy();
    expect(screen.getByText(/Test Reviewer decided this on .*as recommended/)).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: 'Execution trace' }));
    expect(screen.getByText('Decided APPROVE, as recommended')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Check integrity' }));
    expect(await screen.findByText(/^Intact: all \d+ hashes match$/)).toBeTruthy();
  });

  it('needs a reason before a person can go against the recommendation', async () => {
    const { openCase, startReview, decide } = await openApp();
    await openCase('SYN-1002');
    await startReview();
    await decide(/^Approve/);
    const reason = screen.getByLabelText<HTMLTextAreaElement>('Why depart from the recommendation?');
    expect(reason.validity.valueMissing).toBe(true);
    expect(screen.queryByText('Final outcome')).toBeNull();

    await decide(/^Approve/, { comment: 'Seen in branch' });
    expect(await screen.findByText(/against the recommendation/)).toBeTruthy();
    expect(screen.getByText('Seen in branch')).toBeTruthy();
  });

  it('will not open an account on a confirmed sanctions match, whoever approves it', async () => {
    const { openCase, startReview, decide, user } = await openApp();
    await openCase('SYN-1005');
    await startReview();
    await decide(/^Approve/, { comment: 'I know them' });
    expect((await screen.findByRole('alert')).textContent).toContain('No approval overrides this');

    await user.click(screen.getByRole('tab', { name: 'Execution trace' }));
    expect(await screen.findByText('ACTION_BLOCKED')).toBeTruthy();

    await decide(/^Reject/);
    expect(await screen.findByText('Application declined', { selector: '.final-action' })).toBeTruthy();
  });
});

describe('agents working together', () => {
  it('shows one agent asking another, and both visits', async () => {
    const { openCase, startReview, user } = await openApp();
    await openCase('SYN-1003');
    await startReview({ onException: true });
    expect(await screen.findByText('Sent one question back to Identity Consistency')).toBeTruthy();
    const identity = await node(/Identity Consistency Agent/);
    await waitFor(() => expect(identity.textContent).toContain('Ran 2 times'));

    await user.click(identity);
    const detail = await region('Identity Consistency Agent detail');
    expect(within(detail).getAllByRole('article')).toHaveLength(2);
    expect(within(detail).getAllByText('find_name_change_evidence').length).toBeGreaterThan(0);
    await user.click(within(detail).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('region', { name: 'Identity Consistency Agent detail' })).toBeNull();
  });

  it('shows an agent that was skipped, and why', async () => {
    const { openCase, startReview } = await openApp();
    await openCase('SYN-1008');
    await startReview();
    await waitFor(async () => expect((await node(/Identity Consistency Agent/)).textContent).toContain('Skipped'));
    const findings = await screen.findByRole('tabpanel');
    expect(await within(findings).findByText(/^Skipped\. There is no usable identity document/)).toBeTruthy();
  });
});

describe('failures', () => {
  it('shows a retry that worked', async () => {
    const { openCase, startReview } = await openApp();
    await openCase('SYN-1001');
    await startReview({ onException: true, fault: 'risk-indicator:MALFORMED_ONCE' });
    expect(await screen.findByText('Account opened', { selector: '.final-action' })).toBeTruthy();
    expect((await node(/Risk Indicator Agent/)).textContent).toContain('1 failed attempt');
  });

  it('shows an agent that stayed down, and asks a person', async () => {
    const { openCase, startReview } = await openApp();
    await openCase('SYN-1001');
    await startReview({ onException: true, fault: 'risk-indicator:PERMANENT_FAILURE' });
    expect(await screen.findByText('Your decision is needed')).toBeTruthy();
    expect((await node(/Risk Indicator Agent/)).textContent).toContain('Failed');
    expect(await screen.findByText(/No result after 3 attempts/)).toBeTruthy();
  });

  it('says when no agent could recommend anything', async () => {
    const { openCase, startReview } = await openApp();
    await openCase('SYN-1001');
    await startReview({ fault: 'recommendation:PERMANENT_FAILURE' });
    expect(await screen.findByText('No agent recommendation, so the supervisor says')).toBeTruthy();
    expect(screen.queryByText(/^Confidence \d+%$/)).toBeNull();
  });

  it('hides the failure menu when the server does not allow it', async () => {
    const { openCase } = await openApp({ env: { ALLOW_FAULT_INJECTION: 'false' } });
    await openCase('SYN-1001');
    expect(screen.queryByLabelText('Simulate a failure')).toBeNull();
  });

  it('explains that the server is down, and recovers', async () => {
    const { user, setOnline } = await openApp({ online: false });
    expect((await screen.findByRole('alert')).textContent).toContain('The server cannot be reached');
    setOnline(true);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Choose a case to review')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps following a review through a lost connection', async () => {
    const { openCase, startReview, setOnline } = await openApp({ env: { MOCK_LATENCY_MS: '100', AGENT_TIMEOUT_MS: '5000' } });
    await openCase('SYN-1001');
    await startReview({ onException: true });
    expect((await screen.findByRole('button', { name: 'Agents working…' })).hasAttribute('disabled')).toBe(true);
    setOnline(false);
    expect((await screen.findByRole('alert')).textContent).toContain('The server cannot be reached');
    setOnline(true);
    expect(await screen.findByText('Account opened', { selector: '.final-action' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('several reviews of one case', () => {
  it('keeps the earlier one, marked as replaced', async () => {
    const { openCase, startReview, user } = await openApp();
    await openCase('SYN-1002');
    await startReview();
    await screen.findByText('Your decision is needed');
    await startReview();
    const choose = await screen.findByLabelText<HTMLSelectElement>('Show');
    await waitFor(() => expect(choose.options).toHaveLength(2));
    await user.selectOptions(choose, choose.options[1]!);
    expect(await screen.findByText('A newer review replaced this one before anyone decided.')).toBeTruthy();
    expect(screen.queryByText('Your decision is needed')).toBeNull();
  });
});

describe('evidence for more autonomy', () => {
  it('compares what people decided with what automation would have done', async () => {
    const app = await openApp({ env: { AUTONOMY_KILL_SWITCH: 'true' } });
    const run = await app.review('SYN-1001', 'HUMAN_APPROVAL_REQUIRED');
    await app.http.post(`/api/runs/${run.id}/decision`).send({ decision: 'APPROVE', reviewer: 'Test Reviewer' }).expect(200);
    await app.user.click(await screen.findByRole('link', { name: 'Autonomy evidence' }));
    expect(await screen.findByText('1 of 1 decisions')).toBeTruthy();
    expect(screen.getByText('100%')).toBeTruthy();
    expect(screen.getByText(/The kill switch is on: every case goes to a person/)).toBeTruthy();
    expect(screen.getByText('Kill switch on.')).toBeTruthy();
  });
});
