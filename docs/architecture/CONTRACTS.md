# Contratos API y eventos (inicial)

Estado: borrador de referencia (Carrera 01). No hay endpoints implementados. Los contratos son agnósticos a proveedor y a stack.

## Convenciones comunes
- Base API: `/v1`
- Auth: bearer token/OIDC (mecanismo PENDIENTE, ADR-008). Toda request autenticada.
- Headers obligatorios en mutaciones: `X-Tenant-ID`, `X-Request-ID`, `Idempotency-Key` (mutaciones).
- Respuesta de error estándar:

```json
{
  "error": {
    "code": "POLICY_DENIED",
    "message": "Action requires approval",
    "tenant_id": "t_123",
    "request_id": "req_123",
    "details": {"action": "payments.transfer"},
    "retryable": false
  }
}
```

## API resumida (OpenAPI-style)

| Método | Ruta | Propósito | AuthZ | Notas |
|---|---|---|---|---|
| POST | `/v1/goals` | Crear objetivo | `goals:create` | Crea goal + plan inicial async |
| GET | `/v1/goals/{goal_id}` | Ver objetivo | `goals:read` | Incluye estado y resumen |
| POST | `/v1/goals/{goal_id}/replan` | Solicitar replan | `goals:update` | Registra decisión |
| GET | `/v1/tasks` | Listar tareas | `tasks:read` | Filtros por tenant/estado/goal |
| POST | `/v1/tasks/{task_id}/cancel` | Cancelar tarea | `tasks:cancel` | Idempotente |
| POST | `/v1/workers/register` | Enrolar worker | worker identity/bootstrap | Token corto, attestation PENDIENTE |
| POST | `/v1/workers/{worker_id}/heartbeat` | Heartbeat/lease renewal | worker identity | TTL/lease |
| POST | `/v1/workers/{worker_id}/events` | Reportar progreso/evidencia | worker identity | Envelope firmado/referenciado |
| POST | `/v1/approvals` | Crear solicitud | servicio interno | Normalmente interno |
| GET | `/v1/approvals` | Listar aprobaciones | `approvals:read` | Por tenant/estado |
| POST | `/v1/approvals/{approval_id}/approve` | Aprobar acción concreta | `approvals:decide` | Requiere payload_hash vigente |
| POST | `/v1/approvals/{approval_id}/reject` | Rechazar | `approvals:decide` | Motivo obligatorio |
| POST | `/v1/monitors` | Crear monitor | `monitors:create` | Intervalo/permisos/presupuesto |
| GET | `/v1/incidents` | Listar incidentes | `incidents:read` | Con evidencia |
| POST | `/v1/media/briefs` | Crear brief multimedia | `media:create` | Valida tenant/brand/budget |
| GET | `/v1/media/assets` | Listar assets | `media:read` | Solo tenant actual |
| POST | `/v1/integrations` | Registrar conector | `integrations:manage` | Secret ref, no secret value |
| POST | `/v1/policies/evaluate` | Evaluar política | interno | Usado por servicios/workers |
| GET | `/v1/audit/events` | Consultar auditoría | `audit:read` | Solo lectura, filtrado por tenant |

## Ejemplos de payload

### POST /v1/goals
```json
{
  "tenant_id": "t_123",
  "title": "Lanzar campaña Q3 de Empresa A",
  "objective": "Preparar plan, assets y monitoreo de lanzamiento",
  "requested_by": "user_1",
  "priority": "high",
  "constraints": {
    "budget_max_usd": 500,
    "deadline_at": "2026-12-31T23:59:59Z",
    "autonomy_level": "autonomous_limited"
  },
  "success_criteria": [
    "Plan aprobado",
    "Assets generados y validados",
    "Monitores activos"
  ]
}
```

### POST /v1/approvals/{id}/approve
```json
{
  "tenant_id": "t_123",
  "approval_id": "apr_456",
  "decision": "approve",
  "actor_id": "user_owner",
  "payload_hash": "sha256:...",
  "reason": "Aprobado para publicación en cuenta oficial",
  "expires_at": "2026-12-06T20:00:00Z"
}
```

## Event envelope (v1)

Todos los eventos usan este sobre. Los consumidores deben ignorar campos desconocidos.

```json
{
  "spec_version": "event.v1",
  "event_id": "evt_01J...",
  "event_type": "task.completed",
  "occurred_at": "2026-12-06T18:40:00Z",
  "tenant_id": "t_123",
  "producer": "orchestrator",
  "correlation_id": "corr_123",
  "causation_id": "evt_01H...",
  "idempotency_key": "task_789_complete",
  "subject": {
    "type": "task",
    "id": "task_789"
  },
  "data": {},
  "meta": {
    "schema_version": "1.0",
    "sensitivity": "internal"
  }
}
```

## Catálogo mínimo de eventos

| event_type | Productor | Datos mínimos (data) | Consumidores |
|---|---|---|---|
| `goal.created` | AI CEO Core | goal_id, title, priority, requested_by | Orchestrator, Audit, UI |
| `plan.created` | AI CEO Core | plan_id, goal_id, task_count | Audit, UI |
| `task.created` | Orchestrator | task_id, goal_id, type, required_capabilities | Scheduler, Audit |
| `task.assigned` | Orchestrator | task_id, worker_id, lease_id, expires_at | Audit, Monitoring |
| `task.started` | Worker | task_id, worker_id, attempt | Orchestrator, Audit |
| `task.completed` | Worker/Orchestrator | task_id, outcome, evidence_refs[] | CEO Core, Audit, UI |
| `task.failed` | Worker/Orchestrator | task_id, error_code, retryable, evidence_refs[] | CEO Core, Orchestrator |
| `approval.requested` | Approval Service | approval_id, action, payload_hash, risk, expires_at | UI/Chat, Audit |
| `approval.granted` | Approval Service | approval_id, actor_id, payload_hash | Orchestrator/Service, Audit |
| `approval.rejected` | Approval Service | approval_id, actor_id, reason | Requesting service, Audit |
| `monitor.result` | Monitoring worker | monitor_id, status, latency_ms, evidence_ref | Monitoring Intelligence |
| `incident.opened` | Monitoring Intelligence | incident_id, severity, source, summary | Notification, CEO Core, Audit |
| `media.asset.generated` | Media Worker | asset_id, tenant_id, provider, cost, license, checksum | Media Orchestration, Audit |
| `budget.threshold.reached` | Cost Engine | tenant_id, scope, limit, current | Notification, CEO Core |
| `worker.heartbeat.missed` | Worker Registry | worker_id, last_seen_at | Orchestrator, Monitoring |

## Reglas de contrato
- No incluir secretos, tokens, PII innecesaria ni contenido sensible sin clasificación.
- Los payloads grandes van a object storage; el evento lleva referencia (`evidence_ref`/`artifact_ref`).
- Los consumidores deben ser idempotentes y tolerar reordenación leve (usar `occurred_at` + `event_id`).
- Compatibilidad: añadir campos opcionales no rompe `v1`; eliminar/renombrar requiere versión nueva.
