import type {
  AgentId,
  AgentResult,
  AutonomyMode,
  FaultPlan,
  OnboardingCase,
  ParsedDecision,
  WorkflowState,
} from '@boit/shared';
import type { ActionService } from '../actions/actionService.ts';
import { AGENTS } from '../agents/registry.ts';
import type { AuditLog } from '../audit/auditLog.ts';
import type { Config } from '../config.ts';
import type { CaseRepository } from '../db/caseRepository.ts';
import { type Db, transaction } from '../db/database.ts';
import type { RunRecord, RunRepository } from '../db/runRepository.ts';
import { AppError, conflict } from '../errors.ts';
import { withFault } from '../llm/faultInjection.ts';
import type { LlmProvider } from '../llm/provider.ts';
import { evaluatePolicy } from '../policy/autonomyPolicy.ts';
import type { AgentRunner } from '../runtime/agentRunner.ts';
import { type Directive, decideNext } from './supervisor.ts';

export interface OrchestratorDeps {
  db: Db;
  config: Config;
  cases: CaseRepository;
  runs: RunRepository;
  audit: AuditLog;
  actions: ActionService;
  runner: AgentRunner;
  provider: LlmProvider;
}

/** Carries out the supervisor's decisions and saves the state after each one. */
export class Orchestrator {
  private readonly deps: OrchestratorDeps;
  private readonly live = new Map<string, Promise<void>>();

  constructor(deps: OrchestratorDeps) {
    this.deps = deps;
  }

  /** Creates a run and starts it in the background. */
  start(caseId: string, autonomyMode: AutonomyMode, fault: FaultPlan | null): RunRecord {
    const { db, cases, runs, config, provider } = this.deps;
    if (fault && !config.allowFaultInjection) {
      throw new AppError(403, 'FAULTS_DISABLED', 'Simulated faults are switched off on this server');
    }

    const run = transaction(db, () => {
      const { summary } = cases.get(caseId);
      if (summary.status === 'APPROVED' || summary.status === 'REJECTED') {
        throw conflict(`This case is already ${summary.status.toLowerCase()} and cannot be reviewed again`);
      }
      const previous = runs.listForCase(caseId)[0];
      if (previous?.status === 'QUEUED' || previous?.status === 'RUNNING') {
        throw conflict('A review of this case is already running');
      }
      if (previous?.status === 'AWAITING_HUMAN') {
        runs.transition(previous.id, 'AWAITING_HUMAN', 'CANCELLED', 'SUPERSEDED');
        this.log(previous.id, 'SYSTEM', 'RUN_CANCELLED', 'Replaced by a new review of the same case');
      }
      const created = runs.create({ caseId, autonomyMode, provider: provider.name, fault });
      this.log(created.id, 'SYSTEM', 'RUN_CREATED', 'Review requested', { autonomyMode, provider: provider.name, fault });
      return created;
    });

    this.launch(run.id);
    return run;
  }

  /** Picks up runs that were cut off by a restart, from their last saved state. */
  resumeInterrupted(): number {
    const interrupted = this.deps.runs.listByStatus('QUEUED', 'RUNNING');
    for (const run of interrupted) {
      const abandoned = this.deps.runs.abandonOpenExecutions(run.id);
      this.log(run.id, 'SYSTEM', 'RUN_RESUMED', 'Resumed after a server restart', { abandonedAttempts: abandoned });
      this.launch(run.id);
    }
    return interrupted.length;
  }

  /** Resolves when the run has finished or is waiting for a person. */
  settled(runId: string): Promise<void> {
    return this.live.get(runId) ?? Promise.resolve();
  }

  /** Applies a person's decision. All of it takes effect, or none of it does. */
  decide(runId: string, decision: ParsedDecision): void {
    const { db, runs, actions } = this.deps;
    const run = runs.get(runId);
    if (run.status !== 'AWAITING_HUMAN') throw conflict('This run is not waiting for a decision');
    const advised = run.state.finalRecommendation?.decision;
    const agrees = advised === decision.decision;
    if (!agrees && decision.comment === '') {
      throw new AppError(422, 'COMMENT_REQUIRED', 'Say why you are departing from the recommendation');
    }

    try {
      transaction(db, () => {
        runs.recordDecision(runId, decision, agrees);
        this.deps.audit.append(runId, {
          actorType: 'HUMAN',
          actor: decision.reviewer,
          type: 'HUMAN_DECISION',
          message: `Decided ${decision.decision}${agrees ? ', as recommended' : `, against a recommendation of ${advised}`}`,
          data: { decision: decision.decision, advised, agrees, comment: decision.comment },
        });
        actions.execute(runId);
        runs.transition(runId, 'AWAITING_HUMAN', 'COMPLETED', 'HUMAN_DECIDED');
        this.log(runId, 'SUPERVISOR', 'RUN_COMPLETED', 'Finished by a person’s decision');
      });
    } catch (error) {
      if (error instanceof AppError && error.code === 'ACTION_BLOCKED') {
        // The decision was rolled back, but the attempt still belongs in the record.
        this.deps.audit.append(runId, {
          actorType: 'ACTION',
          actor: 'action-service',
          type: 'ACTION_BLOCKED',
          message: error.message,
          data: { decision: decision.decision, reviewer: decision.reviewer },
        });
      }
      throw error;
    }
  }

  private launch(runId: string): void {
    const work = this.execute(runId).finally(() => this.live.delete(runId));
    this.live.set(runId, work);
  }

  private async execute(runId: string): Promise<void> {
    const { runs, cases, config } = this.deps;
    try {
      const run = runs.get(runId);
      if (run.status === 'QUEUED') {
        runs.transition(runId, 'QUEUED', 'RUNNING');
        this.log(runId, 'SUPERVISOR', 'RUN_STARTED', 'Review started');
      }
      const { payload } = cases.get(run.caseId);
      const provider = withFault(this.deps.provider, run.fault);
      const { state } = run;
      const deadlineAt = Date.now() + config.limits.workflowDeadlineMs;

      for (;;) {
        const directive = decideNext(state, config.limits, Date.now() >= deadlineAt);
        this.logDirective(runId, directive);
        if (directive.type === 'GATE') break;
        await this.apply(runId, directive, state, payload, provider, deadlineAt);
        runs.saveState(runId, state);
      }
      this.passGate(run, state, payload);
    } catch (error) {
      console.error(`Run ${runId} failed`, error);
      this.fail(runId);
    }
  }

  private async apply(
    runId: string,
    directive: Exclude<Directive, { type: 'GATE' }>,
    state: WorkflowState,
    payload: OnboardingCase,
    provider: LlmProvider,
    deadlineAt: number,
  ): Promise<void> {
    switch (directive.type) {
      case 'DISPATCH':
        await Promise.all(
          directive.agents.map((id) => this.dispatch(runId, id, state, payload, provider, deadlineAt)),
        );
        return;
      case 'SKIP':
        state.results[directive.agentId] = { status: 'SKIPPED', reason: directive.reason };
        return;
      case 'CLARIFY':
        // Clearing both results is what makes the supervisor run them again, in order.
        state.clarification = { question: directive.question, previousOutcome: directive.previousOutcome };
        state.clarificationsUsed += 1;
        delete state.results['identity-consistency'];
        delete state.results.recommendation;
        return;
      case 'CONCLUDE':
        state.finalRecommendation = directive.recommendation;
        return;
    }
  }

  private async dispatch<Id extends AgentId>(
    runId: string,
    id: Id,
    state: WorkflowState,
    payload: OnboardingCase,
    provider: LlmProvider,
    deadlineAt: number,
  ): Promise<void> {
    const agent = AGENTS[id];
    state.dispatches += 1;
    const dispatch = state.dispatches;
    // Saved before the work starts, so a crash cannot win back the budget it spent.
    this.deps.runs.saveState(runId, state);

    const { maxClarifications } = this.deps.config.limits;
    const input = agent.buildInput({ payload, state, maxClarifications });
    const result = await this.deps.runner.run<Id>(agent, input, provider, { runId, dispatch, deadlineAt });
    (state.results as Record<AgentId, AgentResult>)[id] = result;
  }

  private passGate(run: RunRecord, state: WorkflowState, payload: OnboardingCase): void {
    const { db, runs, audit, actions, config } = this.deps;
    const gate = evaluatePolicy(run.autonomyMode, state, payload, config.autonomy);
    transaction(db, () => {
      runs.saveGate(run.id, gate);
      audit.append(run.id, {
        actorType: 'POLICY',
        actor: gate.policyVersion,
        type: gate.result === 'AUTO_AUTHORISED' ? 'GATE_PASSED' : 'GATE_HELD',
        message:
          gate.result === 'AUTO_AUTHORISED'
            ? 'Every check passed, so the approval is authorised without a person'
            : `A person must decide. ${gate.reasons.join('. ')}`,
        data: { checks: gate.checks.map(({ id, passed }) => ({ id, passed })) },
      });
      if (gate.result === 'AUTO_AUTHORISED') {
        actions.execute(run.id);
        runs.transition(run.id, 'RUNNING', 'COMPLETED', 'POLICY_AUTHORISED');
        this.log(run.id, 'SUPERVISOR', 'RUN_COMPLETED', 'Finished without a person, within policy');
      } else {
        runs.transition(run.id, 'RUNNING', 'AWAITING_HUMAN');
      }
    });
  }

  private fail(runId: string): void {
    try {
      transaction(this.deps.db, () => {
        const { status } = this.deps.runs.get(runId);
        if (status !== 'QUEUED' && status !== 'RUNNING') return;
        this.deps.runs.transition(runId, status, 'FAILED', 'ORCHESTRATOR_ERROR');
        this.log(runId, 'SYSTEM', 'RUN_FAILED', 'The review stopped on an unexpected error. No action was taken');
      });
    } catch (error) {
      console.error(`Run ${runId} could not be marked as failed`, error);
    }
  }

  private logDirective(runId: string, directive: Directive): void {
    const { type, reason, ...data } = directive;
    const subject =
      directive.type === 'DISPATCH'
        ? ` ${directive.agents.map((id) => AGENTS[id].name).join(' and ')}`
        : directive.type === 'SKIP'
          ? ` ${AGENTS[directive.agentId].name}`
          : directive.type === 'CLARIFY'
            ? ` ${AGENTS['identity-consistency'].name}: ${directive.question}`
            : '';
    this.log(runId, 'SUPERVISOR', `SUPERVISOR_${type}`, `${VERBS[type]}${subject}. ${reason}`, data);
  }

  private log(runId: string, actorType: 'SUPERVISOR' | 'SYSTEM', type: string, message: string, data?: unknown): void {
    this.deps.audit.append(runId, { actorType, actor: actorType.toLowerCase(), type, message, data });
  }
}

const VERBS: Record<Directive['type'], string> = {
  DISPATCH: 'Dispatch',
  SKIP: 'Skip',
  CLARIFY: 'Ask',
  CONCLUDE: 'Conclude',
  GATE: 'Go to the policy gate',
};
