# Test cases

`npm test` runs everything in about 20 seconds. No network, API key or browser is needed.

| Command | Runs |
| --- | --- |
| `npm test` | Everything |
| `npm run test:server` | Contracts, agents, workflow, policy, API, and the server as a real process |
| `npm run test:client` | The React interface, on the real API with an in-memory database |
| `npm run test:coverage` | Everything, with coverage |

## Each requirement in the brief, and what tests it

| Requirement | Cases | File |
| --- | --- | --- |
| Create, upload or select a case | Pick from the list; fill in the form; copy a case; upload a good, faulty, oversized, non-JSON or badly shaped file | `client/test/newCase.test.tsx` |
| Profile, identity, address, employment, documents, risk | Whole case file on screen; 14 ways a case can be invalid | `client/test/journeys.test.tsx`, `shared/test/contracts.test.ts` |
| At least three specialised agents | Each sample's outcome; each agent's tools, inputs and rules | `server/test/workflow.test.ts`, `agents.test.ts` |
| Structured outputs passed between agents | Output schemas; a missing result is explicit; each agent sees only what it needs | `contracts.test.ts`, `workflow.test.ts` |
| Supervisor | Every kind of decision it makes; no side effects | `server/test/supervisor.test.ts` |
| Approve, reject or refer, with explanation | All three, from agents and from people; a basis is required | `workflow.test.ts`, `policy.test.ts` |
| Trace, findings and final outcome on screen | Read from the page after a real review | `client/test/journeys.test.tsx`, `components.test.tsx` |
| Agent failure or incomplete output | Error, timeout, malformed output, permanent failure, false claims, bad tool calls, endless loops | `workflow.test.ts`, `resilience.test.ts` |
| Human approval required | Waits, records the person, needs a reason to depart from the advice | `governance.test.ts`, `journeys.test.tsx` |
| Human review only on exception | A clean case finishes alone; each of the nine checks holds a case by itself | `policy.test.ts`, `journeys.test.tsx` |
| Synthetic data only | Refused by the contract, the API and the form | `contracts.test.ts`, `api.test.ts`, `newCase.test.tsx` |

## Each engineering expectation, and what tests it

| Expectation | Cases | File |
| --- | --- | --- |
| Workflow state | Legal moves only; state survives a closed database; transactions roll back | `governance.test.ts`, `resilience.test.ts` |
| Controlled hand-offs | Independent agents together, dependent ones in order; uncleared documents withheld | `workflow.test.ts` |
| Termination | All 72 mixes of agents working, failing and asking end within limits, with a recommendation | `supervisor.test.ts` |
| Retry | Retries what may recover, not what cannot; tells the model what was wrong | `workflow.test.ts`, `agents.test.ts`, `anthropicProvider.test.ts` |
| Crash recovery | The server process is killed mid-review and finishes the review after a restart | `process.test.ts` |
| Auditability | Events in order; edits refused; tampering found | `governance.test.ts` |
| Recommendation separate from action | No authorisation, no action; one action per run; a sanctions match cannot be approved by anyone | `governance.test.ts`, `api.test.ts` |
| Credible path to autonomy | Clean cases with one thing wrong are never approved automatically; a model cannot overrule the facts | `safety.test.ts` |
| Security | SQL and markup stored as text; steering text caught; error details hidden; size limits; safe configuration | `api.test.ts`, `policy.test.ts`, `config.test.ts` |

## What these tests found

Writing them turned up faults that the first version had. All are fixed.

| Fault | Fix |
| --- | --- |
| A document that showed no name, number or address passed, because nothing on it disagreed | A missing detail is now a finding, and identity cannot be called consistent |
| Name change papers counted even when they were for another name, or one never declared | They must account for every name that differs, and match what was declared |
| A different house number was only a "slight" difference | A different number or postcode is a different address |
| Declared income was not compared with the payslip, and another employer was a minor point | Both now need a person |
| Identity documents without an expiry date, or with one that differs from the application, passed; so did documents dated after the application | Each makes the document unusable |
| The checks on agents' output let a model rate a high-risk country as low risk, or recommend approval against a specialist's verdict | The checks now work out the lowest risk level the facts allow, and read the verdicts |
| "Precious metals" was not recognised as `PRECIOUS_METALS` | Industry names are normalised |
| Uploading a JSON file with the wrong structure could crash the page | Parts with the wrong shape are left out, and the fields are listed as needing attention |

## Not covered

- The Claude provider against the live service. It is tested with canned responses.
- Layout and appearance in real browsers. The interface tests use a simulated page.
- Load, and more than one server at a time.
