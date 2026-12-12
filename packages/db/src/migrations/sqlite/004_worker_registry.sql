-- Worker registry + heartbeat (Carrera 03, fase 3b)
CREATE TABLE IF NOT EXISTS worker_registry (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  worker_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'starting' CHECK (status IN ('starting','healthy','draining','stopped','stale')),
  last_heartbeat_at TEXT NOT NULL,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, worker_id)
);
CREATE INDEX IF NOT EXISTS idx_worker_registry_tenant_status ON worker_registry(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_worker_registry_heartbeat ON worker_registry(status, last_heartbeat_at);
