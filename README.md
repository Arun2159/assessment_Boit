# Multi-Agent Onboarding Case Reviewer

Four specialised AI agents review a synthetic banking onboarding case. A supervisor coordinates them,
a policy gate decides whether a person is needed, and only then is any action taken.

All data is made up. Nothing here connects to a bank.

## Run it

Needs Node.js 22.13 or later (built on 24). No API key, database server or Docker.

```bash
npm install
npm run dev
```

Open <http://localhost:5180>. The database is created and filled with eight sample cases on first start.

| Command | What it does |
| --- | --- |
| `npm test` | Runs every test, in about 20 seconds. The cases are listed in [docs/TEST-CASES.md](docs/TEST-CASES.md) |
| `npm run typecheck` | Strict type check of all three packages |
| `npm run build`, then `npm start` | Builds the client and serves everything from <http://localhost:4100> |
| `npm run db:reset` | Deletes the local database and loads the samples again (stop the server first) |

Settings are optional. To change any, copy `.env.example` to `.env`.

**To use Claude instead of the mock**, set `LLM_PROVIDER=anthropic` and sign in:
`ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`

### What to try

| Case | Shows |
| --- | --- |
| SYN-1001, exception mode | A clean case finishing without a person |
| SYN-1001, human approval mode | The same case waiting for a decision |
| SYN-1003 | One agent sending a question back to another, which changes the outcome |
| SYN-1005, then choose Approve | A confirmed sanctions match that not even a person can override |
| SYN-1007 | Applicant notes that try to instruct the AI |
| SYN-1008 | An agent skipped because its evidence is unusable |
| Any case with "Simulate a failure" | Retry, recovery, and carrying on without an agent |

SYN-1002 has out-of-date proof of address, SYN-1004 is a politically exposed person, and SYN-1006 has
identity details that do not match. A decided case is closed; use "Copy as new case" to try it again.

## Architecture

```mermaid
flowchart LR
  UI[React client] -->|REST| API[Express API]
  API --> ORC[Orchestrator]
  ORC <--> SUP[Supervisor]
  ORC --> RUN[Agent runner]
  RUN --> D[Document Completeness] & I[Identity Consistency] & R[Risk Indicator] & REC[Recommendation]
  RUN <--> LLM[Provider: mock or Claude]
  ORC --> GATE[Policy gate]
  GATE -->|all checks pass| ACT[Action service]
  GATE -->|anything else| H[Person] --> ACT
  ORC & RUN & GATE & ACT --> DB[(SQLite: state, attempts, audit)]
```

| Package | Contents |
| --- | --- |
| `shared/` | Zod schemas and types for cases, agent inputs and outputs, workflow and API. Used by both sides |
| `server/` | API, agents, workflow, policy, persistence |
| `client/` | React interface |

Each package has its tests in `test/`.

The schema is in [server/src/db/schema.sql](server/src/db/schema.sql) and the sample cases are in
[server/data/cases](server/data/cases).

## Agents

| Agent | Goal | Is given | Returns |
| --- | --- | --- | --- |
| Document Completeness | Is every required document present, readable and in date? | Document metadata only | Verdict, missing types, **ids cleared for use** |
| Identity Consistency | Do the documents describe the applicant? | Declared details and only the cleared documents | Verdict, field comparisons, an open question if unsure |
| Risk Indicator | How risky is the relationship? | Risk data and notes, no name or document number | Risk level, findings, extra checks |
| Recommendation | What should happen, and why? | The three reports, **never the raw case** | Approve, reject or refer with its basis, or one clarification request |

What makes these agents and not functions with names:

- Each runs a loop in which the model chooses its next step: call one of its own tools, or answer.
  The Risk agent, for example, looks up due diligence only if it found something.
- Tools supply facts and the model supplies judgement. Tools outside an agent's list are refused.
- Outputs must pass a schema **and** a check against the facts. An agent that calls an expired document
  usable, or cites a finding nobody made, has its output rejected and is told why.
- They affect each other. One agent's output decides what the next may see, whether it runs at all, and
  whether an earlier agent is asked again.

The mock provider plays the model's part in this loop with deterministic rules, so the app runs offline and
tests are repeatable. It goes through the same runner, tools and checks as Claude.

## Workflow and orchestration

The orchestration is custom TypeScript. `decideNext` in
[supervisor.ts](server/src/workflow/supervisor.ts) is a pure function from saved state to the next step:

1. **Dispatch** every agent whose inputs are ready. Documents and Risk start together.
2. **Skip** Identity if no identity document was cleared.
3. **Clarify**: send the Recommendation agent's question back to Identity, at most once.
4. **Conclude** with the recommendation, or with a fallback referral.
5. Go to the **policy gate**.

State is saved after every step, so a run cut off by a crash resumes from where it was.

**It always stops.** Limits apply to attempts, turns and time per agent, and to dispatches, clarifications and
time per run. Reaching any workflow limit gives a referral to a person, never an approval.

**Failures.** Provider errors, timeouts and invalid output are retried with backoff, and the reasons for a
rejection go back to the model. If an agent stays down, the others carry on, the gap is stated in the
recommendation, and approval is ruled out.

**The two modes**

| Mode | Behaviour |
| --- | --- |
| Human approval required | Every case waits for a person |
| Human review only on exception | An approval that passes all nine policy checks finishes alone. Everything else waits |

Rejections are never automatic. Three of the checks read the case itself, so they hold even if every agent
was wrong or was misled.

**Recommendations are not actions.** Agents cannot reach the
[action service](server/src/actions/actionService.ts). It takes no decision as input: it looks up the recorded
authorisation, from a person or the policy, and works out the action from that. Each run can act once.

## Assumptions

- Document text has already been extracted. The app does not read files or images.
- Sanctions, political exposure and media screening results arrive with the case.
- Documents are judged as of the submission date. Proof of address and income may be up to 90 days old.
- An identity document must show a name, date of birth, number and expiry date. Proof of address must show a name and
  the address, and proof of income a name. Income on a document may differ from the declared figure by a tenth.
- The country and industry lists are made up. The high-risk country codes belong to no real country.
- Amounts are in pounds.

## Completed

- Create a case by form, by JSON upload, or by copying one; eight samples to select
- Four agents, supervisor, parallel work, one clarification round
- Both autonomy modes, nine policy checks, a kill switch
- Live workflow view, findings, execution trace, every agent input, tool call and output
- Retries, timeouts, output rejection, degraded mode, fallback, crash recovery, simulated failures
- Hash-chained audit trail with an integrity check
- Agreement between people and agents, as evidence for more autonomy
- 336 automated tests: contracts, agents, workflow, policy, API, crash recovery, and the interface running on the
  real API. [docs/TEST-CASES.md](docs/TEST-CASES.md) maps them to the brief and lists the faults they found

## Known limitations

- **The Claude provider has not been run against the live API.** It is tested against canned responses.
- **No login.** The reviewer's name is typed in, so the trail records a claim, not a proven identity.
- Confidence comes from the model and is not calibrated. The mock's figures are fixed by rule.
- One process and one SQLite file. Two servers must not share a database.
- The hash chain shows that a record was changed, but someone able to rewrite the whole chain could hide it.
- The client polls for progress. Its tests use a simulated page, so appearance was checked by hand.
- Nothing checks the applicant's age, the country that issued the document, or the company number. The brief sets no
  rule for them, and a bank would.

## Security considerations

- **Synthetic only.** A case must declare `"synthetic": true`, or it is refused.
- **Prompt injection.** Case text is marked as data, but that is not relied on. Agents have no tool that acts,
  their outputs are checked against facts, and the gate scans the case for instruction-like text itself. The
  scan is a tripwire and can be evaded.
- **Least data.** Each agent gets only the fields it needs.
- **Input.** Everything is validated with Zod, SQL is parameterised, bodies are capped at 200 KB, and internal
  errors are not shown to the client.
- **Exposure.** The server listens on this machine only. Keys stay on the server and `.env` is not committed.
- **Before using real data with Claude**, settle the terms: the default model needs 30-day data retention, and
  a request declined by a safety classifier may be answered by another Claude model. The model that answered
  is recorded with each attempt.

## Taking it to production

1. Single sign-on, roles, and a second approver for overrides
2. PostgreSQL, with runs on a durable queue such as Temporal so many workers can share them
3. Real document extraction and screening providers behind the existing tool interfaces
4. Encryption, retention rules, regional hosting, and audit events copied to write-once storage
5. An evaluation set of labelled cases that every prompt, model or policy change must pass
6. Tracing, cost and latency monitoring, and alerts on overrides and fallbacks
7. Model risk review, and bias testing across customer groups

## Increasing autonomy safely

The gate runs in both modes. When a person decides every case, it still records what automation would have
done, and the "Autonomy evidence" page compares the two. That is the evidence for each step:

| Step | Allows | Move on when |
| --- | --- | --- |
| 1. Shadow (built) | Nothing automatic | People confirm nearly all would-be approvals, over an agreed number of cases |
| 2. Clean approvals (built) | Low-risk approvals within limits | Sampled checks find no wrong approvals over a set period |
| 3. Evidence gathering | Requesting missing documents and reviewing again | Requests are accurate and complaints stay flat |
| 4. Wider limits | Higher limits, one customer segment at a time | Each segment has its own evidence |

At every step rejections stay with people, a sample of automatic approvals is checked, policy versions are
recorded, and `AUTONOMY_KILL_SWITCH=true` sends everything back to people.

## AI tools used

This was built with **Claude Code** (Claude Opus 5.6). From the assessment brief, the tool wrote the plan in
[docs/PLAN.md](docs/PLAN.md), the code, the tests and this README, and checked the running app in a browser.
Commits carry a `Co-Authored-By` line.

[docs/video/build-session.mp4](docs/video/build-session.mp4) is a screen recording of the build session (51 minutes, no sound).
It is compressed from the original, so motion is not smooth.

### Decisions made personally

> **To be completed by the candidate, in their own words.**

These are the decisions most worth covering. The reasons given are the tool's:

| Decision | Reason | Alternative |
| --- | --- | --- |
| Custom orchestrator | Every control the brief asks for is visible in a few files | LangGraph or similar |
| Mock provider by default | Anyone can run it, and results repeat | A live model only |
| Supervisor as rules, not a model | Control flow should be predictable and testable | A model that picks the next agent |
| Rejections never automatic | Turning someone away has the most serious effect on them | Automating clear rejections |
| Recommendation agent cannot see the case | Its reasons must trace back to specialist findings | Giving it everything |
| SQLite built into Node | Nothing to install | PostgreSQL |
