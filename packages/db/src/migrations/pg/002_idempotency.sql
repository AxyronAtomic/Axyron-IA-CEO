-- Idempotency keys for API mutations (tenant-scoped).
CREATE TABLE IF NOT EXISTS idempotency_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL,
  route TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_json JSONB NOT NULL,
  resource_type TEXT NULL,
  resource_id TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  UNIQUE (tenant_id, actor_id, route, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_idempotency_keys_lookup ON idempotency_keys(tenant_id, actor_id, route, idempotency_key);
