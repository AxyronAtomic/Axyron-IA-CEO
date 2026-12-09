-- AXYRON C02 MVP schema (PostgreSQL)
-- Append-only tables enforced by triggers: audit_events, task_attempts, decisions, evidence, approval_decisions.

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','archived')),
  owner_user_id TEXT NULL,
  config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner','admin','operator','viewer','agent_service')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_tenant_id ON memberships(tenant_id);
CREATE INDEX IF NOT EXISTS idx_memberships_user_id ON memberships(user_id);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_tenant_id ON projects(tenant_id);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  project_id TEXT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  objective TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','planned','in_progress','evaluating','pending_approval','blocked','replanning','completed','failed','cancelled','rejected')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
  success_criteria_json JSONB NOT NULL,
  constraints_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  requested_by TEXT NULL REFERENCES users(id) ON DELETE RESTRICT,
  assigned_agent_id TEXT NULL,
  current_plan_id TEXT NULL,
  context_summary TEXT NULL,
  completed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goals_tenant_status_created ON goals(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','superseded','failed','completed','cancelled')),
  parent_plan_id TEXT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  trigger TEXT NOT NULL CHECK (trigger IN ('initial','replan','manual','policy')),
  rationale TEXT NOT NULL,
  assumptions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  risk_level TEXT NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low','medium','high')),
  created_by_type TEXT NOT NULL CHECK (created_by_type IN ('human','system','agent')),
  created_by_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (tenant_id, goal_id, version)
);
CREATE INDEX IF NOT EXISTS idx_plans_tenant_goal ON plans(tenant_id, goal_id);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  parent_task_id TEXT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'analysis' CHECK (type IN ('analysis','orchestration','tool_execution','approval','human_input','verification')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','pending_approval','queued','leased','running','succeeded','failed','blocked','dead_letter','rejected','cancelled','verified')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
  required_capabilities_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  input_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  expected_output_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  policy_context_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT NOT NULL,
  assigned_worker_id TEXT NULL,
  lease_id TEXT NULL,
  lease_expires_at TIMESTAMPTZ NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  last_error_code TEXT NULL,
  blocked_reason TEXT NULL,
  depends_on_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_tasks_tenant_status_goal ON tasks(tenant_id, status, goal_id);
CREATE INDEX IF NOT EXISTS idx_tasks_tenant_plan ON tasks(tenant_id, plan_id);

CREATE TABLE IF NOT EXISTS task_attempts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  attempt_no INTEGER NOT NULL,
  worker_id TEXT NULL,
  status TEXT NOT NULL CHECK (status IN ('started','succeeded','failed','cancelled','timed_out')),
  input_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_snapshot_json JSONB NULL,
  error_code TEXT NULL,
  error_text TEXT NULL,
  evidence_refs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ NULL,
  UNIQUE (tenant_id, task_id, attempt_no)
);
CREATE INDEX IF NOT EXISTS idx_task_attempts_tenant_task ON task_attempts(tenant_id, task_id);

CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  goal_id TEXT NULL REFERENCES goals(id) ON DELETE RESTRICT,
  plan_id TEXT NULL REFERENCES plans(id) ON DELETE RESTRICT,
  task_id TEXT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human','agent','system','policy')),
  actor_id TEXT NOT NULL,
  decision_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  rationale TEXT NOT NULL DEFAULT '',
  input_refs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  output_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_decisions_tenant_goal ON decisions(tenant_id, goal_id);
CREATE INDEX IF NOT EXISTS idx_decisions_tenant_created ON decisions(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS evidence (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('goal','plan','task','approval','incident','media_asset')),
  subject_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  uri_ref TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  mime_type TEXT NULL,
  size_bytes BIGINT NULL,
  producer_type TEXT NOT NULL,
  producer_id TEXT NOT NULL,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evidence_tenant_subject ON evidence(tenant_id, subject_type, subject_id);

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  action_type TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  risk_level TEXT NOT NULL CHECK (risk_level IN ('low','medium','high')),
  requested_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','expired','cancelled')),
  expires_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approval_requests_tenant_status_expires ON approval_requests(tenant_id, status, expires_at);

CREATE TABLE IF NOT EXISTS approval_decisions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  approval_request_id TEXT NOT NULL REFERENCES approval_requests(id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  reason TEXT NOT NULL DEFAULT '',
  payload_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_approval_decisions_request ON approval_decisions(tenant_id, approval_request_id);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  "authorization" TEXT NOT NULL CHECK ("authorization" IN ('allow','deny','require_approval','not_applicable')),
  outcome TEXT NOT NULL CHECK (outcome IN ('success','failure','blocked','pending')),
  correlation_id TEXT NOT NULL,
  causation_id TEXT NULL,
  request_id TEXT NULL,
  evidence_ref TEXT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash TEXT NULL,
  event_hash TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_events_tenant_occurred ON audit_events(tenant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_correlation ON audit_events(correlation_id);

CREATE TABLE IF NOT EXISTS outbox_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  schema_version TEXT NOT NULL DEFAULT '1.0',
  occurred_at TIMESTAMPTZ NOT NULL,
  producer TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  causation_id TEXT NULL,
  idempotency_key TEXT NOT NULL,
  subject_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','failed','dead_letter')),
  available_at TIMESTAMPTZ NOT NULL,
  published_at TIMESTAMPTZ NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_outbox_events_status_available ON outbox_events(status, available_at);
CREATE INDEX IF NOT EXISTS idx_outbox_events_tenant ON outbox_events(tenant_id);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','leased','running','succeeded','failed','dead_letter','cancelled')),
  priority INTEGER NOT NULL DEFAULT 100,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key TEXT NOT NULL,
  run_at TIMESTAMPTZ NOT NULL,
  lease_owner TEXT NULL,
  lease_expires_at TIMESTAMPTZ NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  last_error TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_jobs_status_run_priority ON jobs(status, run_at, priority);

-- Append-only enforcement
CREATE OR REPLACE FUNCTION axyron_prevent_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_events_no_update ON audit_events;
CREATE TRIGGER trg_audit_events_no_update BEFORE UPDATE ON audit_events FOR EACH ROW EXECUTE FUNCTION axyron_prevent_mutation();
DROP TRIGGER IF EXISTS trg_audit_events_no_delete ON audit_events;
CREATE TRIGGER trg_audit_events_no_delete BEFORE DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION axyron_prevent_mutation();

DROP TRIGGER IF EXISTS trg_task_attempts_no_update ON task_attempts;
CREATE TRIGGER trg_task_attempts_no_update BEFORE UPDATE ON task_attempts FOR EACH ROW EXECUTE FUNCTION axyron_prevent_mutation();
DROP TRIGGER IF EXISTS trg_task_attempts_no_delete ON task_attempts;
CREATE TRIGGER trg_task_attempts_no_delete BEFORE DELETE ON task_attempts FOR EACH ROW EXECUTE FUNCTION axyron_prevent_mutation();

DROP TRIGGER IF EXISTS trg_decisions_no_update ON decisions;
CREATE TRIGGER trg_decisions_no_update BEFORE UPDATE ON decisions FOR EACH ROW EXECUTE FUNCTION axyron_prevent_mutation();
DROP TRIGGER IF EXISTS trg_decisions_no_delete ON decisions;
CREATE TRIGGER trg_decisions_no_delete BEFORE DELETE ON decisions FOR EACH ROW EXECUTE FUNCTION axyron_prevent_mutation();

DROP TRIGGER IF EXISTS trg_evidence_no_update ON evidence;
CREATE TRIGGER trg_evidence_no_update BEFORE UPDATE ON evidence FOR EACH ROW EXECUTE FUNCTION axyron_prevent_mutation();
DROP TRIGGER IF EXISTS trg_evidence_no_delete ON evidence;
CREATE TRIGGER trg_evidence_no_delete BEFORE DELETE ON evidence FOR EACH ROW EXECUTE FUNCTION axyron_prevent_mutation();

DROP TRIGGER IF EXISTS trg_approval_decisions_no_update ON approval_decisions;
CREATE TRIGGER trg_approval_decisions_no_update BEFORE UPDATE ON approval_decisions FOR EACH ROW EXECUTE FUNCTION axyron_prevent_mutation();
DROP TRIGGER IF EXISTS trg_approval_decisions_no_delete ON approval_decisions;
CREATE TRIGGER trg_approval_decisions_no_delete BEFORE DELETE ON approval_decisions FOR EACH ROW EXECUTE FUNCTION axyron_prevent_mutation();
