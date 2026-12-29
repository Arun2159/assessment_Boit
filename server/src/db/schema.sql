-- Schema for the onboarding case reviewer (SQLite). Applied on start-up; every statement is idempotent.

CREATE TABLE IF NOT EXISTS cases (
  id             TEXT PRIMARY KEY,
  reference      TEXT NOT NULL UNIQUE,
  applicant_name TEXT NOT NULL,
  source         TEXT NOT NULL CHECK (source IN ('SEED', 'FORM', 'UPLOAD')),
  status         TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'APPROVED', 'REJECTED', 'REFERRED')),
  payload        TEXT NOT NULL CHECK (json_valid(payload)),   -- the validated OnboardingCase, never edited
  created_at     TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS workflow_runs (
  id                 TEXT PRIMARY KEY,
  case_id            TEXT NOT NULL REFERENCES cases (id),
  autonomy_mode      TEXT NOT NULL CHECK (autonomy_mode IN ('HUMAN_APPROVAL_REQUIRED', 'HUMAN_ON_EXCEPTION')),
  status             TEXT NOT NULL CHECK (status IN ('QUEUED', 'RUNNING', 'AWAITING_HUMAN', 'COMPLETED', 'FAILED', 'CANCELLED')),
  provider           TEXT NOT NULL,
  fault              TEXT CHECK (fault IS NULL OR json_valid(fault)),
  state              TEXT NOT NULL CHECK (json_valid(state)),  -- WorkflowState snapshot
  gate               TEXT CHECK (gate IS NULL OR json_valid(gate)),
  termination_reason TEXT,
  started_at         TEXT NOT NULL,
  finished_at        TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_runs_case ON workflow_runs (case_id, started_at DESC);

-- A case can have at most one live run.
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_live_run_per_case
  ON workflow_runs (case_id) WHERE status IN ('QUEUED', 'RUNNING', 'AWAITING_HUMAN');

-- One row per attempt, so retries stay visible.
CREATE TABLE IF NOT EXISTS agent_executions (
  id             TEXT PRIMARY KEY,
  run_id         TEXT NOT NULL REFERENCES workflow_runs (id),
  agent_id       TEXT NOT NULL,
  dispatch       INTEGER NOT NULL,
  attempt        INTEGER NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
  input          TEXT NOT NULL,
  output         TEXT,
  tool_calls     TEXT NOT NULL DEFAULT '[]',
  error_kind     TEXT,
  error          TEXT,
  model          TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  input_tokens   INTEGER NOT NULL DEFAULT 0,
  output_tokens  INTEGER NOT NULL DEFAULT 0,
  started_at     TEXT NOT NULL,
  duration_ms    INTEGER,
  UNIQUE (run_id, agent_id, dispatch, attempt)
) STRICT;

CREATE TABLE IF NOT EXISTS human_decisions (
  id             TEXT PRIMARY KEY,
  run_id         TEXT NOT NULL UNIQUE REFERENCES workflow_runs (id),
  decision       TEXT NOT NULL CHECK (decision IN ('APPROVE', 'REJECT', 'REFER')),
  reviewer       TEXT NOT NULL,
  comment        TEXT NOT NULL,
  agrees_with_ai INTEGER NOT NULL CHECK (agrees_with_ai IN (0, 1)),
  created_at     TEXT NOT NULL
) STRICT;

-- What was actually done. A row needs an authorisation, and a run can cause only one action.
CREATE TABLE IF NOT EXISTS actions (
  id                TEXT PRIMARY KEY,
  run_id            TEXT NOT NULL UNIQUE REFERENCES workflow_runs (id),
  case_id           TEXT NOT NULL REFERENCES cases (id),
  type              TEXT NOT NULL CHECK (type IN ('OPEN_ACCOUNT', 'DECLINE_APPLICATION', 'ROUTE_TO_MANUAL_REVIEW')),
  authorised_by     TEXT NOT NULL CHECK (authorised_by IN ('HUMAN', 'POLICY')),
  authorisation_ref TEXT NOT NULL,
  detail            TEXT NOT NULL,
  created_at        TEXT NOT NULL
) STRICT;

-- Append-only, and chained by hash within each run.
CREATE TABLE IF NOT EXISTS audit_events (
  run_id     TEXT NOT NULL REFERENCES workflow_runs (id),
  run_seq    INTEGER NOT NULL,
  at         TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor      TEXT NOT NULL,
  type       TEXT NOT NULL,
  message    TEXT NOT NULL,
  data       TEXT NOT NULL,
  prev_hash  TEXT NOT NULL,
  hash       TEXT NOT NULL,
  PRIMARY KEY (run_id, run_seq)
) STRICT;

CREATE TRIGGER IF NOT EXISTS audit_events_no_update BEFORE UPDATE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;

CREATE TRIGGER IF NOT EXISTS audit_events_no_delete BEFORE DELETE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END;
