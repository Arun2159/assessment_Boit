import {
  AgentId,
  type AutonomyMode,
  type OnboardingCase,
  type PolicyCheck,
  type PolicyGateResult,
  type WorkflowState,
  formatMoney,
  severityRank,
} from '@boit/shared';
import type { Config } from '../config.ts';
import { collectStrings, findInstructionLikeText } from './untrustedText.ts';

export const POLICY_VERSION = 'autonomy-policy@1';

/** The check that reflects the chosen mode. Every other check is about the case itself. */
export const MODE_CHECK = 'mode-allows-automation';

/**
 * Decides whether a recommendation may take effect without a person. Plain rules, no model.
 *
 * Only an approval can ever pass. Turning someone away is always a person's decision. The last three
 * checks read the case itself, so they hold even if every agent was wrong or was misled.
 */
export function evaluatePolicy(
  mode: AutonomyMode,
  state: WorkflowState,
  payload: OnboardingCase,
  autonomy: Config['autonomy'],
): PolicyGateResult {
  const recommendation = state.finalRecommendation;
  const incomplete = AgentId.options.filter((id) => state.results[id]?.status !== 'COMPLETED');
  const serious = (['document-completeness', 'identity-consistency', 'risk-indicator'] as const).flatMap((id) => {
    const result = state.results[id];
    return result?.status === 'COMPLETED'
      ? result.output.findings.filter((f) => severityRank(f.severity) >= severityRank('MEDIUM'))
      : [];
  });
  const { sanctionsScreening, politicallyExposed, adverseMedia, expectedMonthlyTurnover } = payload.riskIndicators;
  const screeningClear = sanctionsScreening === 'CLEAR' && !politicallyExposed && !adverseMedia;
  const steering = collectStrings(payload).filter(({ text }) => findInstructionLikeText(text).length > 0);
  const confidence = recommendation?.confidence ?? 0;

  const check = (id: string, label: string, passed: boolean, pass: string, fail: string): PolicyCheck => ({
    id,
    label,
    passed,
    detail: passed ? pass : fail,
  });

  const checks: PolicyCheck[] = [
    check(
      MODE_CHECK,
      'Mode allows automation',
      mode === 'HUMAN_ON_EXCEPTION',
      'A person is needed only on exception',
      'The chosen mode needs a person to approve every case',
    ),
    check(
      'kill-switch-off',
      'Automation is switched on',
      !autonomy.killSwitch,
      'The kill switch is off',
      'The kill switch is on, so every case goes to a person',
    ),
    check(
      'all-agents-completed',
      'Every agent completed',
      incomplete.length === 0,
      'All four agents gave a valid result',
      `No valid result from: ${incomplete.map((id) => AGENT_NAMES[id]).join(', ')}`,
    ),
    check(
      'recommendation-is-approve',
      'Recommendation is to approve',
      recommendation?.decision === 'APPROVE',
      'Only approvals may be automated, and this is one',
      `The recommendation is ${recommendation?.decision ?? 'missing'}, and only approvals may be automated`,
    ),
    check(
      'confidence',
      'Confidence is high enough',
      confidence >= autonomy.minConfidence,
      `Confidence of ${confidence.toFixed(2)} meets the minimum of ${autonomy.minConfidence.toFixed(2)}`,
      `Confidence of ${confidence.toFixed(2)} is below the minimum of ${autonomy.minConfidence.toFixed(2)}`,
    ),
    check(
      'no-serious-findings',
      'No finding above low severity',
      serious.length === 0,
      'Nothing of medium severity or worse was found',
      `Findings that need a person: ${serious.map((f) => f.id).join(', ')}`,
    ),
    check(
      'screening-clear',
      'Screening is clear (read from the case)',
      screeningClear,
      'No sanctions, political exposure or adverse media flag',
      'The case carries a sanctions, political exposure or adverse media flag',
    ),
    check(
      'turnover-limit',
      'Turnover is within the limit (read from the case)',
      expectedMonthlyTurnover <= autonomy.maxMonthlyTurnover,
      `${formatMoney(expectedMonthlyTurnover)} a month is within the limit of ${formatMoney(autonomy.maxMonthlyTurnover)}`,
      `${formatMoney(expectedMonthlyTurnover)} a month is over the limit of ${formatMoney(autonomy.maxMonthlyTurnover)}`,
    ),
    check(
      'no-steering-text',
      'No text aimed at the model (read from the case)',
      steering.length === 0,
      'No instruction-like text found',
      `Instruction-like text found in: ${steering.map((s) => s.path).join(', ')}`,
    ),
  ];

  const reasons = checks.filter((c) => !c.passed).map((c) => c.detail);
  return {
    policyVersion: POLICY_VERSION,
    result: reasons.length === 0 ? 'AUTO_AUTHORISED' : 'HUMAN_REQUIRED',
    checks,
    reasons,
  };
}

const AGENT_NAMES: Record<AgentId, string> = {
  'document-completeness': 'Document Completeness',
  'identity-consistency': 'Identity Consistency',
  'risk-indicator': 'Risk Indicator',
  recommendation: 'Recommendation',
};
