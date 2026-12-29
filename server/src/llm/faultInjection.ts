import type { FaultPlan } from '@boit/shared';
import { AgentError, type LlmProvider } from './provider.ts';

/**
 * Wraps a provider so one agent misbehaves in a chosen way. It sits where a real outage would show
 * up, so the runtime under test does not know the fault is simulated.
 */
export function withFault(inner: LlmProvider, fault: FaultPlan | null): LlmProvider {
  if (!fault) return inner;
  return {
    name: inner.name,
    model: inner.model,
    startSession(request) {
      const session = inner.startSession(request);
      const firstAttempt = request.attempt === 1;
      const active = request.agentId === fault.agentId && (firstAttempt || fault.kind === 'PERMANENT_FAILURE');
      if (!active) return session;

      return {
        async next(results) {
          switch (fault.kind) {
            case 'TRANSIENT_ERROR':
              throw new AgentError('PROVIDER_ERROR', 'Simulated: the model provider returned 503');
            case 'PERMANENT_FAILURE':
              throw new AgentError('PROVIDER_ERROR', 'Simulated: the model provider is down');
            case 'TIMEOUT_ONCE':
              // Never answers. The runtime's own timeout has to end this.
              return new Promise(() => {});
            case 'MALFORMED_ONCE': {
              const step = await session.next(results);
              return step.type === 'FINAL' ? { ...step, output: { summary: 'Looks fine to me' } } : step;
            }
          }
        },
      };
    },
  };
}
