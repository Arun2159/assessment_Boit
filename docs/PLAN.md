# Development plan

Written before any code, from the assessment brief.

## 1. What is being assessed

Whether several agents *actually collaborate* on a case, under control, with a path to more
autonomy. The brief says outright that "multiple functions called agents" is not enough. So
each agent needs a goal, a typed input, a typed output, its own tools and a place in a workflow
that something else (the supervisor) controls.

## 2. Requirement map

| Brief | Where it will live |
| --- | --- |
| React + Node + TypeScript both sides | `client/`, `server/`, `shared/` npm workspaces |
| Relational database | SQLite, `server/src/db/schema.sql` |
| Agent orchestration | Custom TypeScript: `server/src/workflow/` |
| LLM or mocked AI | `server/src/llm/`: mock by default, Claude optional |
| Create, upload or select a case | Form, JSON upload, seeded list |
| Profile, identity, address, employment, documents, risk | `shared/src/case.ts` |
| At least three specialised agents | Document, Identity, Risk, Recommendation |
| Typed outputs between agents | Zod schemas in `shared/src/agents.ts` |
| Supervisor | `supervisor.ts` decides, `orchestrator.ts` executes |
| Approve / Reject / Refer with explanation | Recommendation output, each point tied to a finding |
| Trace, findings, final outcome on screen | Run view in the client |
| Agent failure or incomplete output | Retry, validation feedback, degraded mode, safe fallback |
| Two autonomy modes | `policy/autonomyPolicy.ts` |
| AI recommendation separate from action | `actions/actionService.ts` needs an authorisation record |
| Auditability | Append-only, hash-chained `audit_events` |
| Workflow state, termination conditions | `stateMachine.ts`, limits in `config.ts` |
| Automated test | `server/test/` |

## 3. Workflow

```
            ┌─ Document Completeness ──► Identity Consistency ─┐
Case ──────►│                                                  ├─► Recommendation ─► Policy gate ─┬─► Action
            └─ Risk Indicator ─────────────────────────────────┘        │                         └─► Human ─► Action
                                      ▲                                 │
                                      └──── one clarification round ────┘
```

## 4. Build order (one commit or more each)

1. Repository, plan, workspace tooling
2. Shared contracts: case, agents, workflow, API
3. Database schema, repositories, audit chain, synthetic cases
4. Agent runtime, provider layer, the four agents
5. Supervisor, state machine, policy gate, action service, orchestrator
6. REST API
7. Tests
8. React client
9. README, disclosure, final check against section 2

## 5. Out of scope for the session

Authentication, real document OCR, real screening providers, and a job queue. Each is covered in
the README under limitations and productionising.
