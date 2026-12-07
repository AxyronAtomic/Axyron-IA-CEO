# Modelo de dominio inicial

Estado: diseño lógico (Carrera 01). Nombres y campos orientativos; esquema físico PENDIENTE de ADR-008.

## Diagrama de entidades (ER lógico)

```mermaid
erDiagram
    TENANT ||--o{ MEMBERSHIP : has
    TENANT ||--o{ PROJECT : owns
    TENANT ||--o{ GOAL : owns
    TENANT ||--o{ AGENT_PROFILE : configures
    TENANT ||--o{ INTEGRATION : connects
    TENANT ||--o{ MONITOR : configures
    TENANT ||--o{ MEDIA_ASSET : owns
    TENANT ||--o{ BUDGET : allocates
    TENANT ||--o{ AUDIT_EVENT : records

    USER ||--o{ MEMBERSHIP : belongs
    PROJECT ||--o{ GOAL : contains
    GOAL ||--o{ PLAN : has
    PLAN ||--o{ TASK : breaks_into
    TASK ||--o{ TASK_ATTEMPT : retries
    TASK }o--o| WORKER : leased_to
    TASK ||--o{ EVIDENCE : produces
    GOAL ||--o{ DECISION : records
    TASK ||--o{ APPROVAL_REQUEST : may_require
    APPROVAL_REQUEST ||--o{ APPROVAL_DECISION : resolved_by
    MONITOR ||--o{ INCIDENT : raises
    INCIDENT ||--o{ ALERT : notifies
    MEDIA_BRIEF ||--o{ MEDIA_JOB : generates
    MEDIA_JOB ||--o{ MEDIA_ASSET : outputs
    INTEGRATION ||--o{ SECRET_REF : uses
    BUDGET ||--o{ USAGE_RECORD : tracks
```

## Entidades principales

| Entidad | Campos clave (mínimo) | Invariantes |
|---|---|---|
| Tenant | id, name, status, owner_id, created_at, config | Aislado; todo recurso hijo lleva tenant_id; suspensión bloquea ejecución nueva |
| User | id, email/idp_ref, display_name, status | Identidad global; acceso a tenants vía Membership |
| Membership | id, tenant_id, user_id, roles[], status | Única activa por user+tenant; RBAC se evalúa por tenant |
| AgentProfile | id, tenant_id, name, mandate, allowed_tools[], autonomy_level, budget_ref | No puede exceder políticas del tenant; sin autoelevación |
| Worker | id, worker_class, capabilities[], tenant_scope, status, last_heartbeat_at, attestation_ref | Debe estar enrolado y no revocado para recibir leases |
| Integration | id, tenant_id, provider_key, scopes[], status, secret_ref, rate_limit_policy | Secret por referencia; no compartir entre tenants |
| Goal | id, tenant_id, project_id?, title, objective, status, priority, success_criteria[], budget_max, created_by | Estado trazable; no "completed" sin evaluación/evidencia |
| Plan | id, tenant_id, goal_id, version, status, assumptions[], risk_level | Inmutable por versión; replans crean nueva versión |
| Task | id, tenant_id, goal_id, plan_id, type, status, required_capabilities[], policy_context, idempotency_key | Solo ejecutable si policy allow y lease válido |
| TaskAttempt | id, tenant_id, task_id, worker_id, attempt_no, started_at, ended_at, outcome | Append-only por intento |
| Decision | id, tenant_id, goal_id?, actor_type(human/agent/system), summary, rationale, evidence_refs[] | No borrar; corregir con nueva decisión vinculada |
| ApprovalRequest | id, tenant_id, action_type, payload_hash, scope, risk, requested_by, expires_at, status | Específica y expirable; un solo payload_hash |
| ApprovalDecision | id, tenant_id, approval_request_id, actor_id, decision, reason, decided_at | Actor autorizado; auditable |
| Evidence | id, tenant_id, subject_type, subject_id, kind, uri/ref, hash, created_at | Inmutable; referencia verificable |
| Monitor | id, tenant_id, source_type, target, schedule, policy, status, last_check_at | No afirmar cobertura sin checks exitosos |
| Incident | id, tenant_id, monitor_id?, severity, status, opened_at, dedupe_key | Dedupe por clave/ventana; evidencia obligatoria |
| Alert | id, tenant_id, incident_id, channel, status, delivered_at | No incluye secretos ni datos cross-tenant |
| MediaBrief | id, tenant_id, project_id?, objective, audience, brand_profile_ref, budget_max, status | Requiere tenant y contexto de marca |
| MediaJob | id, tenant_id, brief_id, job_type, provider_ref, status, cost_estimate, cost_actual | Coste y proveedor registrados |
| MediaAsset | id, tenant_id, brief_id?, type, uri/ref, checksum, format, license_ref, consent_ref?, provider_ref, cost | Manifest completo; no publicar sin policy/aprobación |
| Budget | id, tenant_id, scope_type, scope_id, period, limit_amount, currency | Aplica antes de ejecución costosa |
| UsageRecord | id, tenant_id, source_type, source_id, provider_ref?, amount, unit, cost | Inmutable; enlazado a evidencia/job |
| AuditEvent | id, tenant_id?, actor, action, target, authorization, outcome, occurred_at, evidence_ref | Append-only; no editable por servicios de negocio |

## Invariantes de dominio
1. **Tenant scope:** ninguna consulta/mutación de negocio se ejecuta sin `tenant_id` válido (excepto operaciones globales de plataforma explícitas y auditadas).
2. **Autorización servidor:** la policy se evalúa en Control Plane antes de ejecutar acción sensible.
3. **Evidencia antes de cierre:** un Goal/Task no pasa a `completed/verified` sin evidencia asociada.
4. **Aprobaciones no transferibles:** una aprobación aplica solo a `payload_hash` + alcance + ventana temporal.
5. **Idempotencia:** comandos mutantes y eventos son deduplicables.
6. **No secretos en dominio:** solo `secret_ref`, nunca valor.
7. **Inmutabilidad selectiva:** AuditEvent, UsageRecord, TaskAttempt, Evidence son append-only.

## Estados orientativos

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> planned
    planned --> pending_approval
    planned --> queued
    pending_approval --> queued: approved
    pending_approval --> rejected: rejected/expired
    queued --> leased
    leased --> running
    running --> succeeded
    running --> failed
    running --> blocked
    failed --> queued: retry policy
    blocked --> planned: replan
    succeeded --> verified
    verified --> [*]
    rejected --> [*]
```

*Nota:* no todas las entidades usan todos los estados; cada servicio definirá su subconjunto.
