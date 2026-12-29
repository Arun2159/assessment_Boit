import type { AutonomyMetrics } from '@boit/shared';
import type { RunRecord, RunRepository } from '../db/runRepository.ts';
import { MODE_CHECK } from './autonomyPolicy.ts';

/**
 * Evidence for widening autonomy. The policy gate runs in both modes, so every case a person decides
 * also shows what automation would have done with it, at no risk.
 */
export function measureAutonomy(runs: RunRepository): AutonomyMetrics {
  const all = runs.listAll();
  const decided = all.flatMap((run) => {
    const decision = runs.decision(run.id);
    return decision ? [{ run, decision }] : [];
  });
  const shadow = decided.filter(({ run }) => wouldHaveBeenAutomatic(run));
  const agreed = decided.filter(({ decision }) => decision.agreesWithAi).length;

  return {
    runs: all.length,
    finished: all.filter((run) => run.status === 'COMPLETED').length,
    autoAuthorised: all.filter((run) => run.terminationReason === 'POLICY_AUTHORISED').length,
    humanDecisions: decided.length,
    humanAgreed: agreed,
    agreementRate: decided.length === 0 ? null : agreed / decided.length,
    shadowEligible: shadow.length,
    shadowAgreed: shadow.filter(({ decision }) => decision.decision === 'APPROVE').length,
  };
}

const wouldHaveBeenAutomatic = (run: RunRecord): boolean =>
  run.gate?.checks.every((check) => check.passed || check.id === MODE_CHECK) ?? false;
