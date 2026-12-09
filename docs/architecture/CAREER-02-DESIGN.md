# Carrera 02 — Diseño técnico: AI CEO Core

- **Estado:** Propuesta de diseño (pendiente aceptación del propietario)
- **Fecha:** 2026-12-06
- **Autor:** Arquitectura (subagente)
- **Depende de:** C01 aceptada por propietario (2026-12-06)
- **Desbloquea (al implementar):** C03, C04, parte de C08
- **No implementa:** código de producto, infraestructura cloud, proveedores pagados

## 1. Contexto y objetivo

Carrera 02 construye el **núcleo ejecutivo** (AI CEO Core) dentro del Control Plane (ADR-001): recibe objetivos, mantiene contexto, formula planes, delega trabajo, evalúa resultados con evidencia y replanifica. **No ejecuta acciones externas directamente**; delega a Orchestrator/Workers mediante contratos (ADR-001, ADR-003).

Resultado esperado de C02 (cuando se implemente): un servicio/API trazable capaz de crear un plan, asignar trabajo, recibir evidencias, detectar bloqueos y replanificar; sin ejecutar acciones fuera de permisos ni atribuir resultados no verificados.

## 2. Alineación con ADRs

| ADR | Implicación en C02 |
|---|---|
| ADR-001 Híbrido | CEO Core vive en Control Plane; workers son externos; estado autoritativo en DB control plane. |
| ADR-002 Multi-tenant | `tenant_id` en toda tabla/evento/comando/log; repositorios con scoping obligatorio; tests negativos cross-tenant. |
| ADR-003 Runtime propio | No dependencia de Claude Code/OpenCode; se definen interfaces `ModelGateway`/`ToolAdapter` pero el runtime es propio. |
| ADR-004 Contratos | API `/v1`, envelopes de evento `event.v1`, idempotencia, versionado. |
| ADR-005 Aprobación humana | Policy check antes de acciones sensibles; estados `pending_approval`; aprobación vinculada a `payload_hash`. |
| ADR-006 Adaptadores | `ModelGateway`, `SecretProvider`, `ArtifactStore`, `JobQueue` como puertos. |
| ADR-007 Observabilidad | logs estructurados, `audit_events` append-only, `correlation_id/causation_id`, evidencias con hash. |
| ADR-008/009 Stack MVP | TS/Node, Postgres (SQLite dev), outbox/jobs en DB, auth local-owner. **Propuesta pendiente aceptación**. |

## 3. Componentes del AI CEO Core (alcance C02)

```mermaid
flowchart TB
    subgraph ControlPlaneAPI[Control Plane API]
        API[HTTP API /v1]
        Auth[AuthN/AuthZ + Tenant Scope]
        Policy[Policy Engine]
        Approval[Approval Service]
        Audit[Audit Service]
    end

    subgraph CEOCore[AI CEO Core]
        GoalSvc[Goal Service]
        PlanSvc[Planning Service]
        DecisionSvc[Decision Service]
        EvalSvc[Evaluation Service]
        OODA[OODA Coordinator]
        ContextAsm[Context Assembler]
    end

    subgraph Orchestration[C02 mínima / interfaz C03]
        TaskSvc[Task Service]
        Dispatch[Dispatch Port -> JobQueue]
    end

    subgraph Ports[Puertos / adaptadores]
        DB[(Postgres/SQLite)]
        Queue[Outbox/JobQueue]
        Artifacts[ArtifactStore]
        Models[ModelGateway - stub]
        Secrets[SecretProvider]
    end

    API --> Auth --> GoalSvc
    API --> TaskSvc
    API --> Approval
    GoalSvc --> PlanSvc --> TaskSvc
    GoalSvc --> DecisionSvc
    OODA --> GoalSvc
    OODA --> EvalSvc
    OODA --> PlanSvc
    EvalSvc --> Policy
    TaskSvc --> Policy
    TaskSvc --> Dispatch --> Queue
    GoalSvc --> Audit
    TaskSvc --> Audit
    Approval --> Audit
    CEOCore --> DB
    Queue --> DB
```

### Responsabilidades

| Componente | Responsabilidad | No hace |
|---|---|---|
| Goal Service | CRUD/control de objetivos, estado, criterios de éxito, presupuesto/límites | No ejecuta tareas ni llama herramientas |
| Planning Service | Descompone goal en plan versionado + tareas (DAG); genera plan determinista en MVP (sin LLM requerido) | No ejecuta; no marca completado sin evaluación |
| OODA Coordinator | Ciclo observe→orient→decide→act sobre goals activos; dispara replan/evaluación | No ejecuta acciones externas; usa ports |
| Evaluation Service | Verifica evidencias contra criterios de aceptación; decide pass/fail/blocked/replan | No fabrica evidencia; no cierra sin evidencia |
| Decision Service | Registra decisiones (humano/agente/sistema) con rationale y evidence_refs | No borra historial |
| Task Service | Crea/actualiza tareas, dependencias, intentos; aplica policy gate | No ejecuta payload |
| Policy Engine (MVP) | Evalúa `allow/deny/require_approval/allow_with_limits` por acción/tenant/rol/riesgo | No autentica usuarios (lo hace AuthN) |
| Approval Service | Crea solicitudes, registra decisión humana, valida payload_hash/expiración/actor | No ejecuta la acción aprobada (emite comando/evento) |
| Audit Service | Append-only de audit_events; hash encadenado opcional MVP | No edita/borrra eventos |
| Context Assembler | Construye contexto mínimo para planificación/evaluación (goal, plan, tareas, evidencias, decisiones) | No accede cross-tenant |

### Fuera de alcance C02 (solo interfaces)
- Ejecución real por workers (C03/C04).
- Model Gateway con proveedor real (C14+ / ADR-014).
- Memoria semántica/vector (C07).
- UI web/chat (C22/C23).
- Scheduler distribuido real (C03).

## 4. Modelo de datos concreto (MVP)

Convenciones: UUID/ULID como `id` (decisión de formato al implementar; ULID preferible por orden). Todas las tablas de negocio llevan `tenant_id` NOT NULL. Timestamps `created_at/updated_at` UTC. JSONB para campos extensibles. Sin secretos en claro.

### 4.1 Tablas núcleo

#### tenants
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | `tnt_...` |
| name | text | |
| status | enum | `active|suspended|archived` |
| owner_user_id | fk users nullable | |
| config | jsonb | límites, flags |
| created_at/updated_at | timestamptz | |

#### users
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| email | text unique | |
| display_name | text | |
| password_hash | text nullable | solo `local-owner`; null si OIDC futuro |
| status | enum | `active|disabled` |
| created_at | timestamptz | |

#### memberships
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | fk tenants | índice |
| user_id | fk users | |
| role | enum/text | `owner|admin|operator|viewer|agent_service` |
| status | enum | `active|revoked` |
| unique(tenant_id,user_id) | | |

#### projects
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | fk | |
| name | text | |
| status | enum | `active|archived` |
| metadata | jsonb | |

#### goals
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | fk | índice |
| project_id | fk nullable | |
| title | text | |
| objective | text | descripción operativa |
| status | enum | ver máquina de estados |
| priority | enum | `low|normal|high|critical` |
| success_criteria | jsonb | lista estructurada (ver §6) |
| constraints | jsonb | budget_max, deadline_at, autonomy_level, max_replans |
| requested_by | fk users | |
| assigned_agent_id | fk agent_profiles nullable | |
| current_plan_id | fk plans nullable | |
| context_summary | text nullable | resumen compacto para replan |
| completed_at | timestamptz nullable | solo con evaluación passed |
| created_at/updated_at | timestamptz | |

#### plans
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | fk | |
| goal_id | fk goals | |
| version | int | incremental por goal |
| status | enum | `draft|active|superseded|failed|completed|cancelled` |
| parent_plan_id | fk plans nullable | replan referencia anterior |
| trigger | enum | `initial|replan|manual|policy` |
| rationale | text | por qué este plan |
| assumptions | jsonb | |
| risk_level | enum | `low|medium|high` |
| created_by_type | enum | `human|system|agent` |
| created_by_id | text | |
| created_at | timestamptz | inmutable lógico por versión |

#### tasks
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | fk | |
| goal_id | fk | |
| plan_id | fk | |
| parent_task_id | fk tasks nullable | subtareas |
| title | text | |
| description | text | |
| type | enum/text | `analysis|orchestration|tool_execution|approval|human_input|verification` |
| status | enum | ver máquina de estados |
| priority | enum | |
| required_capabilities | jsonb | lista |
| input | jsonb | payload de entrada |
| expected_output | jsonb | contrato de salida esperado |
| policy_context | jsonb | acción, riesgo, coste estimado |
| idempotency_key | text | unique por tenant+scope |
| assigned_worker_id | text nullable | |
| lease_id | text nullable | |
| lease_expires_at | timestamptz nullable | |
| attempt_count | int default 0 | |
| max_attempts | int default 3 | |
| last_error_code | text nullable | |
| blocked_reason | text nullable | |
| depends_on | jsonb | lista de task_ids (MVP); tabla join en normalización posterior |
| created_at/updated_at | timestamptz | |

#### task_attempts (append-only)
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | fk | |
| task_id | fk | |
| attempt_no | int | |
| worker_id | text nullable | null si sistema/manual |
| status | enum | `started|succeeded|failed|cancelled|timed_out` |
| input_snapshot | jsonb | |
| output_snapshot | jsonb nullable | |
| error_code/text | nullable | |
| evidence_refs | jsonb | |
| started_at/ended_at | timestamptz | |

#### decisions (append-only)
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | fk | |
| goal_id | fk nullable | |
| plan_id | fk nullable | |
| task_id | fk nullable | |
| actor_type | enum | `human|agent|system|policy` |
| actor_id | text | |
| decision_type | enum | `plan_created|replan|task_assignment|approval_requested|approval_granted|approval_denied|goal_completed|goal_blocked|policy_evaluated|evidence_evaluated` |
| summary | text | |
| rationale | text | |
| input_refs | jsonb | contexto/evidencias consideradas |
| output | jsonb | decisión tomada |
| created_at | timestamptz | |

#### evidence (append-only)
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | fk | |
| subject_type | enum | `goal|plan|task|approval|incident|media_asset` |
| subject_id | text | |
| kind | enum/text | `log|artifact|http_response|screenshot|diff|report|metric|manual_attestation` |
| uri_ref | text | ruta/storage ref (`artifact://...` o path) |
| content_hash | text | sha256 |
| mime_type | text nullable | |
| size_bytes | bigint nullable | |
| producer_type/id | text | worker/service/user |
| metadata | jsonb | |
| created_at | timestamptz | |

#### approval_requests
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | fk | |
| subject_type/id | text | goal/task/action |
| action_type | text | ej. `task.execute.external` |
| payload_hash | text | sha256 del payload canónico |
| payload | jsonb | resumen estructurado (sin secretos) |
| risk_level | enum | |
| requested_by | text | |
| status | enum | `pending|approved|rejected|expired|cancelled` |
| expires_at | timestamptz | |
| created_at | timestamptz | |

#### approval_decisions (append-only)
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | fk | |
| approval_request_id | fk | |
| actor_id | fk users | |
| decision | enum | `approve|reject` |
| reason | text | |
| payload_hash | text | debe coincidir |
| created_at | timestamptz | |

#### audit_events (append-only)
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | text nullable | null solo eventos plataforma globales explícitos |
| occurred_at | timestamptz | |
| actor_type/id | text | |
| action | text | `goal.created`, `policy.denied`, etc. |
| target_type/id | text | |
| authorization | enum | `allow|deny|require_approval|not_applicable` |
| outcome | enum | `success|failure|blocked|pending` |
| correlation_id | text | |
| causation_id | text nullable | |
| request_id | text nullable | |
| evidence_ref | text nullable | |
| payload | jsonb | redacted/safe |
| prev_hash | text nullable | encadenado hash opcional MVP |
| event_hash | text nullable | |

#### outbox_events (transactional outbox)
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | = event_id |
| tenant_id | text | |
| event_type | text | |
| schema_version | text | `1.0` |
| occurred_at | timestamptz | |
| producer | text | |
| correlation_id/causation_id | text | |
| idempotency_key | text | |
| subject_type/id | text | |
| payload | jsonb | |
| status | enum | `pending|published|failed|dead_letter` |
| available_at | timestamptz | |
| published_at | timestamptz nullable | |
| attempts | int | |

#### jobs (cola MVP)
| Campo | Tipo | Notas |
|---|---|---|
| id | pk | |
| tenant_id | text | |
| job_type | text | `task.dispatch`, `goal.evaluate`, etc. |
| status | enum | `queued|leased|running|succeeded|failed|dead_letter|cancelled` |
| priority | int | |
| payload | jsonb | |
| idempotency_key | text unique | |
| run_at | timestamptz | |
| lease_owner | text nullable | |
| lease_expires_at | timestamptz nullable | |
| attempt/max_attempts | int | |
| last_error | text nullable | |
| created_at/updated_at | timestamptz | |

### 4.2 Índices mínimos (C02)
- `goals(tenant_id, status, created_at desc)`
- `tasks(tenant_id, status, goal_id)`; `tasks(tenant_id, idempotency_key)` unique
- `task_attempts(tenant_id, task_id, attempt_no)` unique
- `audit_events(tenant_id, occurred_at desc)`; `audit_events(correlation_id)`
- `outbox_events(status, available_at)`; unique `event_id`
- `jobs(status, run_at, priority)`; unique `(tenant_id,idempotency_key)`
- `approval_requests(tenant_id, status, expires_at)`

### 4.3 Invariantes de esquema
- Ninguna FK de negocio cruza tenants (validar en servicio + test).
- `audit_events`, `task_attempts`, `evidence`, `decisions`, `approval_decisions` son append-only (sin UPDATE/DELETE en repositorio; permisos DB en C25).
- `goal.completed_at` solo se setea por transición validada por Evaluation Service.
- `payload_hash` de aprobación = hash canónico (JSON canonicalizado) del payload de acción.

## 5. Máquinas de estado

### 5.1 Goal

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> planned: plan.created
    draft --> cancelled: cancel
    planned --> in_progress: task dispatched/started
    planned --> pending_approval: approval required
    planned --> blocked: dependency/policy/budget block
    pending_approval --> planned: approved
    pending_approval --> rejected: rejected/expired
    in_progress --> evaluating: all tasks terminal / checkpoint
    in_progress --> blocked: blocker detected
    in_progress --> pending_approval: sensitive action
    evaluating --> completed: evaluation passed + evidence
    evaluating --> replanning: evaluation failed/replan needed
    evaluating --> blocked: missing evidence / external block
    blocked --> replanning: recovery path exists
    blocked --> cancelled: unrecoverable / manual
    replanning --> planned: new plan version created
    replanning --> failed: max replans / no viable plan
    failed --> replanning: manual retry with new constraints
    completed --> [*]
    cancelled --> [*]
    rejected --> [*]
```

**Reglas:**
- `completed` requiere: todos los criterios de éxito evaluados, evidencias enlazadas, decisión `goal_completed` registrada, sin tareas críticas pendientes.
- `replanning` crea nuevo `plans.version`; el plan anterior pasa a `superseded`.
- Límite: `constraints.max_replans` (default 3) → pasa a `failed`/`blocked` y notifica.

### 5.2 Plan

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> active: validated + tasks created
    active --> superseded: replan
    active --> completed: goal completed
    active --> failed: goal failed/cancelled
    active --> cancelled: manual
    superseded --> [*]
    completed --> [*]
    failed --> [*]
    cancelled --> [*]
```

Planes son **inmutables por versión**. Cambiar el plan = nueva fila `plan` con `parent_plan_id`.

### 5.3 Task

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> ready: deps satisfied + policy precheck ok
    pending --> blocked: dep failed / missing input
    pending --> cancelled: cancelled
    ready --> pending_approval: policy requires approval
    ready --> queued: dispatch accepted
    pending_approval --> ready: approved
    pending_approval --> rejected: rejected/expired
    queued --> leased: worker lease granted
    leased --> running: attempt started
    running --> succeeded: result + evidence accepted
    running --> failed: error / invalid result
    running --> blocked: needs human/external input
    failed --> ready: retry (attempt < max_attempts)
    failed --> dead_letter: retries exhausted
    blocked --> ready: unblocked
    succeeded --> verified: evaluation passed
    verified --> [*]
    dead_letter --> [*]
    rejected --> [*]
    cancelled --> [*]
```

**Reglas:**
- Transición a `queued`/`leased` solo si policy != deny y presupuesto ok.
- `succeeded` != `verified`: `succeeded` = worker entregó resultado; `verified` = Evaluation Service confirmó contra criterio esperado.
- Idempotencia: re-dispatch con mismo `idempotency_key` no crea tarea duplicada.

### 5.4 Decision (registro, no máquina de estado compleja)

`decisions` es append-only. Tipos mínimos C02:
- `plan_created`, `plan_superseded`, `replan_triggered`
- `task_created`, `task_dispatched`, `task_retry_scheduled`, `task_cancelled`
- `policy_evaluated` (allow/deny/require_approval)
- `approval_requested`, `approval_granted`, `approval_denied`, `approval_expired`
- `evidence_evaluated` (pass/fail/inconclusive)
- `goal_completed`, `goal_blocked`, `goal_failed`

Cada decisión incluye: actor, rationale, input_refs (IDs de goal/plan/task/evidence), output estructurado.

## 6. Ciclo OODA (AI CEO Core)

El ciclo corre por goal activo. En MVP es un **coordinador determinista** invocado por: creación de goal, evento de tarea terminal, timeout/heartbeat perdido (futuro), comando manual de replan/evaluate.

```mermaid
flowchart LR
    O[Observe] --> Or[Orient]
    Or --> D[Decide]
    D --> A[Act]
    A --> O
```

### Observe
- Cargar goal, plan activo, tareas, intentos, evidencias, aprobaciones pendientes, presupuesto/uso (C02: uso local).
- Fuentes: DB transaccional + outbox events. (Futuro: memoria C07, monitores C18).
- Salida: `ObservationSnapshot` (inmutable, con timestamp, correlation_id).

### Orient
- Calcular estado agregado: progreso (% tareas verified), bloqueos, tareas fallidas, approvals pendientes, budget restante, desviación de criterios.
- Detectar señales: `all_tasks_terminal`, `task_dead_letter`, `approval_expired`, `evidence_missing`, `budget_exceeded`, `max_replans_reached`, `deadline_risk`.
- Salida: `Orientation` con `signals[]` y `recommended_actions[]`.

### Decide
- Reglas deterministas MVP (sin LLM requerido):
  - Si hay aprobación pendiente crítica → esperar (no actuar).
  - Si tarea failed y retry disponible → `schedule_retry`.
  - Si tarea dead_letter y plan tiene alternativa → `replan`.
  - Si evidencias completas y criterios pasan → `complete_goal`.
  - Si faltan evidencias para criterio → `request_evidence` / marcar blocked.
  - Si max replans alcanzado → `fail_goal` + decisión.
  - Si policy deny → `block_task` + decisión + audit.
- (Futuro C08/C14) ModelGateway puede proponer plan; Policy Engine valida.
- Registrar `decision` por cada decisión material.

### Act
- Emitir comandos/eventos idempotentes: crear plan, encolar tareas, solicitar aprobación, marcar goal completed/blocked/failed, notificar (stub C02).
- Todas las acciones pasan por Policy check.
- Persistir transición + audit + outbox en la misma transacción.

### Cadencia MVP
- Síncrono en endpoints críticos: `POST /goals` (crea goal+plan inicial), webhook/evento interno `task.completed/failed`.
- Job periódico `goal.evaluate` (dispatcher DB) cada N segundos/minutos configurable para goals `in_progress` (polling simple, idempotente).

## 7. Contratos API específicos de C02

Base `/v1`. Headers: `Authorization`, `X-Tenant-ID`, `X-Request-ID`, `Idempotency-Key` (mutaciones). Errores según `docs/architecture/CONTRACTS.md`.

### 7.1 Endpoints C02

| Método | Ruta | Propósito | AuthZ | Idempotente |
|---|---|---|---|---|
| POST | `/v1/goals` | Crear goal + plan inicial + tareas | `goals:create` | Sí (Idempotency-Key) |
| GET | `/v1/goals` | Listar goals por tenant | `goals:read` | Sí |
| GET | `/v1/goals/{goalId}` | Detalle goal + plan activo + resumen tareas | `goals:read` | Sí |
| POST | `/v1/goals/{goalId}/replan` | Forzar replan | `goals:update` | Sí |
| POST | `/v1/goals/{goalId}/cancel` | Cancelar goal | `goals:update` | Sí |
| POST | `/v1/goals/{goalId}/evaluate` | Forzar evaluación OODA | `goals:update` | Sí |
| GET | `/v1/goals/{goalId}/plans` | Listar versiones de plan | `plans:read` | Sí |
| GET | `/v1/goals/{goalId}/decisions` | Listar decisiones | `decisions:read` | Sí |
| GET | `/v1/tasks` | Listar tareas (filtros: goal_id,status) | `tasks:read` | Sí |
| GET | `/v1/tasks/{taskId}` | Detalle tarea + intentos + evidencias | `tasks:read` | Sí |
| POST | `/v1/tasks/{taskId}/cancel` | Cancelar tarea | `tasks:cancel` | Sí |
| POST | `/v1/tasks/{taskId}/report` | Worker/sistema reporta resultado + evidencias | `tasks:report` o worker identity | Sí |
| POST | `/v1/tasks/{taskId}/retry` | Reintentar tarea fallida | `tasks:update` | Sí |
| POST | `/v1/approvals` | Crear solicitud (interno/servicio) | `approvals:create` | Sí |
| GET | `/v1/approvals` | Listar | `approvals:read` | Sí |
| GET | `/v1/approvals/{approvalId}` | Detalle | `approvals:read` | Sí |
| POST | `/v1/approvals/{approvalId}/approve` | Aprobar | `approvals:decide` | Sí |
| POST | `/v1/approvals/{approvalId}/reject` | Rechazar | `approvals:decide` | Sí |
| GET | `/v1/audit/events` | Consultar auditoría | `audit:read` | Sí |
| POST | `/v1/policies/evaluate` | Evaluar política (interno) | service/internal | Sí |
| GET | `/v1/health` | Salud | público (sin secretos) | Sí |

### 7.2 Ejemplos de payload C02

#### POST /v1/goals (request)
```json
{
  "tenant_id": "tnt_001",
  "project_id": "prj_001",
  "title": "Preparar informe semanal operativo",
  "objective": "Generar informe con métricas y bloqueos de la semana",
  "priority": "high",
  "requested_by": "usr_owner",
  "constraints": {
    "budget_max_usd": 10,
    "deadline_at": "2026-12-07T18:00:00Z",
    "autonomy_level": "supervised",
    "max_replans": 2
  },
  "success_criteria": [
    {"id":"sc1","type":"artifact_exists","description":"Informe generado","required":true},
    {"id":"sc2","type":"manual_approval","description":"Propietario aprueba informe","required":true}
  ],
  "initial_tasks": [
    {"title":"Recopilar métricas","type":"analysis","required_capabilities":["internal.data"],"depends_on":[]},
    {"title":"Redactar informe","type":"analysis","required_capabilities":["internal.doc"],"depends_on":["Recopilar métricas"]},
    {"title":"Solicitar aprobación","type":"approval","required_capabilities":["internal.approval"],"depends_on":["Redactar informe"]}
  ]
}
```

#### POST /v1/goals (response 201)
```json
{
  "goal": {"id":"goal_001","tenant_id":"tnt_001","status":"planned","current_plan_id":"plan_001"},
  "plan": {"id":"plan_001","version":1,"status":"active","task_count":3},
  "tasks": [
    {"id":"task_001","status":"ready"},
    {"id":"task_002","status":"pending"},
    {"id":"task_003","status":"pending"}
  ],
  "decision_id": "dec_001",
  "correlation_id": "corr_001"
}
```

#### POST /v1/tasks/{taskId}/report
```json
{
  "tenant_id": "tnt_001",
  "task_id": "task_001",
  "worker_id": "local-system",
  "attempt_no": 1,
  "outcome": "succeeded",
  "output": {"summary":"Métricas recopiladas","metrics_count":12},
  "evidence": [
    {"kind":"report","uri_ref":"artifact://tnt_001/tasks/task_001/metrics.json","content_hash":"sha256:...","mime_type":"application/json"}
  ],
  "correlation_id": "corr_001"
}
```

#### POST /v1/policies/evaluate (interno)
```json
{
  "tenant_id":"tnt_001",
  "actor":{"type":"agent","id":"ceo-core"},
  "action":"task.dispatch",
  "resource":{"type":"task","id":"task_003"},
  "context":{"risk":"medium","estimated_cost_usd":0,"capabilities":["internal.approval"],"autonomy_level":"supervised"}
}
```
Response:
```json
{
  "decision":"require_approval",
  "reason":"autonomy_level=supervised requires approval for external/irreversible actions; approval-type task requires explicit human decision",
  "required_approvals":1,
  "policy_id":"pol_default_supervised_v1"
}
```

## 8. Contratos de eventos C02

Usan envelope `event.v1` de `docs/architecture/CONTRACTS.md`.

| event_type | Productor | Datos mínimos | Consumidores |
|---|---|---|---|
| `goal.created` | goal-service | goal_id, tenant_id, title, priority, requested_by, plan_id | audit, orchestrator, ui |
| `goal.status_changed` | goal-service | goal_id, from, to, reason | audit, ui |
| `plan.created` | planning-service | plan_id, goal_id, version, task_count, trigger | audit, ui |
| `plan.superseded` | planning-service | plan_id, goal_id, new_plan_id, reason | audit |
| `task.created` | task-service | task_id, goal_id, plan_id, type, depends_on | orchestrator, audit |
| `task.ready` | task-service | task_id, required_capabilities | scheduler/dispatcher |
| `task.dispatched` | task-service | task_id, job_id, idempotency_key | audit |
| `task.started` | worker/runtime | task_id, attempt_no, worker_id | orchestrator, audit |
| `task.completed` | worker/runtime | task_id, attempt_no, outcome, evidence_refs | ceo-core, audit |
| `task.failed` | worker/runtime | task_id, attempt_no, error_code, retryable, evidence_refs | ceo-core, orchestrator |
| `task.blocked` | task-service/ceo | task_id, reason, blocker_type | ceo-core, audit, ui |
| `decision.recorded` | decision-service | decision_id, decision_type, subject_type/id, actor_type | audit, ui |
| `approval.requested` | approval-service | approval_id, action_type, payload_hash, risk, expires_at | ui/chat, audit |
| `approval.granted` | approval-service | approval_id, actor_id, payload_hash | task-service/ceo-core, audit |
| `approval.rejected` | approval-service | approval_id, actor_id, reason | ceo-core, audit |
| `approval.expired` | approval-service/job | approval_id, payload_hash | ceo-core, audit |
| `evidence.recorded` | evidence-service | evidence_id, subject_type/id, kind, content_hash | ceo-core, audit |
| `evaluation.completed` | evaluation-service | subject_type/id, result(pass/fail/inconclusive), criteria_results | ceo-core, audit |
| `budget.threshold.reached` | cost-service (futuro) | tenant_id, scope, limit, current | ceo-core, notification |

**Regla outbox:** el evento se escribe en `outbox_events` en la misma transacción que el cambio de estado. El dispatcher lo publica/marca después (at-least-once). Consumidores idempotentes por `event_id`/`idempotency_key`.

## 9. Política de evaluación de evidencias

### 9.1 Principio
Una tarea/goal **no se marca completada** por declaración textual. Se marca `succeeded/verified/completed` solo cuando la evaluación pasa contra criterios definidos y evidencias verificables.

### 9.2 Tipos de criterio (MVP)
| Tipo | Qué valida | Evidencia mínima |
|---|---|---|
| `artifact_exists` | Existe artefacto referenciado | evidence.kind=artifact/report + uri_ref + content_hash |
| `task_status` | Tareas dependientes verified | task.status + decision/evaluation |
| `manual_approval` | Aprobación humana registrada | approval_decision.approve + actor autorizado + payload_hash |
| `http_check` | Resultado HTTP esperado (futuro worker) | evidence.kind=http_response + status/body hash |
| `metric_threshold` | Métrica dentro de umbral (futuro) | evidence.kind=metric |
| `manual_attestation` | Declaración humana firmada (casos excepcionales) | evidence.kind=manual_attestation + actor + reason |

### 9.3 Algoritmo de evaluación (MVP)
1. Cargar goal + success_criteria + tareas + evidencias + approvals.
2. Para cada criterio `required=true`: buscar evidencias/estados que lo satisfagan.
3. Resultado por criterio: `pass | fail | missing_evidence | pending_approval | not_applicable`.
4. Resultado agregado:
   - `pass` si todos los required pasan.
   - `pending` si hay criterios pendientes de aprobación/evidencia pero sin fallo.
   - `fail` si algún required falla o hay dead_letter sin recuperación.
5. Registrar `evaluation.completed` + `decision.recorded` (evidence_evaluated).
6. Solo si agregado == `pass` → transición goal a `completed`.

### 9.4 Reglas anti-alucinación de estado
- "Hecho" sin evidence_ref => inválido para cierre.
- Worker reporta `succeeded` pero falta evidencia requerida => task queda `succeeded` pendiente de `verified` o pasa a `blocked` (`evidence_missing`).
- Reintentos no borran intentos previos (append-only).

## 10. Integración con Policy Engine y Approval

### 10.1 Policy Engine MVP
Evaluación síncrona, determinista, basada en reglas:

Entradas: `tenant_id`, `actor`, `action`, `resource`, `context(risk,cost,autonomy_level,capability,data_classification)`.
Salida: `allow | deny | require_approval | allow_with_limits` + reason + limits.

Reglas por defecto (MVP, configurables por tenant):
- `goal.create`: allow para owner/admin.
- `task.dispatch` interno sin coste ni efecto externo: allow.
- `task.dispatch` con capacidad externa/destructiva/publicación/pago: `require_approval` salvo política explícita.
- `task.dispatch` con budget excedido: deny.
- `approval.decide`: solo owner/admin del tenant.
- cross-tenant: deny siempre.
- `autonomy_level=supervised`: require_approval para acciones no-read.
- `autonomy_level=autonomous_limited`: allow dentro de límites (budget, allowlist capacidades), require_approval para alto impacto.
- Lista de alto impacto (mandato): pagos/transferencias, contratación, firma/aceptación términos, borrado irreversible, cambios de propiedad, publicaciones sensibles, comunicaciones masivas, acceso a datos restringidos. → `require_approval`.

### 10.2 Flujo de aprobación
1. Servicio detecta `require_approval`.
2. Crea `approval_request` con `payload_hash` canónico, alcance, expiración, resumen riesgo.
3. Registra audit + evento `approval.requested`.
4. Goal/task pasa a `pending_approval`.
5. Humano decide vía API (autenticado, tenant-scoped).
6. Approval Service valida: actor autorizado, request pendiente, no expirada, `payload_hash` coincide.
7. Registra `approval_decision` + audit + evento.
8. Si approved: se emite comando autorizado (job/event) para continuar; no se reevalúa como acción distinta.
9. Si rejected/expired: task/goal a `rejected`/`blocked` según caso; OODA reorienta.

### 10.3 Payload hash (norma)
- JSON canonicalizado (claves ordenadas, sin whitespace no significativo).
- Incluye: tenant_id, action_type, target_id, parámetros relevantes, límite de coste, expiración.
- Hash: `sha256:<hex>`.
- Cualquier cambio de payload invalida la aprobación.

## 11. Manejo de bloqueos y replanificación

| Bloqueo | Detección | Respuesta |
|---|---|---|
| Dependencia fallida | task dep en `failed/dead_letter` | bloquear dependientes; OODA evalúa replan |
| Política denegada | policy decision deny | task blocked (`policy_denied`), audit, decisión; no retry automático |
| Aprobación pendiente | approval pending | goal/task `pending_approval`; sin dispatch |
| Aprobación expirada/rechazada | expiry job / decisión | task blocked/rejected; OODA decide alternativa |
| Evidencia faltante | evaluación missing_evidence | solicitar evidencia o crear task de verificación |
| Budget excedido | policy/budget check | deny/block; notificación (futuro) |
| Worker timeout/heartbeat perdido | lease_expires_at < now (C03) | requeue si retries disponibles; si no dead_letter |
| Max reintentos | attempt_count >= max_attempts | dead_letter + decisión + OODA |
| Max replans | plan.version > max_replans | goal failed/blocked; requiere intervención humana |
| Bucle OODA sin progreso | mismo estado tras N ciclos | blocked `no_progress`, escalar a humano |

**Replan:** crea nuevo Plan (version+1), marca plan anterior `superseded`, genera tareas nuevas solo para lo pendiente (no duplicar tareas verified), enlaza decisión `replan_triggered` con causa y evidencias.

## 12. Estructura de repo propuesta (monorepo, sin código aún)

> Propuesta documental. No crear estos directorios hasta aceptación del plan y arranque de implementación.

```text
/
├── apps/
│   ├── control-plane-api/        # API HTTP /v1, wiring de servicios
│   │   ├── src/
│   │   │   ├── routes/
│   │   │   ├── middleware/        # auth, tenant-scope, request-id, idempotency
│   │   │   ├── composition/       # DI/wiring manual simple
│   │   │   └── main.ts
│   │   ├── tests/
│   │   └── package.json
│   └── worker-runtime/           # (C03/C04) worker base
├── packages/
│   ├── domain/                   # entidades, value objects, estados, invariantes
│   │   └── src/
│   │       ├── goals/
│   │       ├── plans/
│   │       ├── tasks/
│   │       ├── decisions/
│   │       ├── approvals/
│   │       ├── evidence/
│   │       └── shared/           # tenantId, ids, errors, Result
│   ├── contracts/                # DTOs, event schemas, API schemas (Zod/JSON Schema)
│   │   └── src/
│   │       ├── api/
│   │       └── events/
│   ├── application/              # casos de uso / services (CEO core, OODA, evaluation)
│   │   └── src/
│   │       ├── goals/
│   │       ├── planning/
│   │       ├── evaluation/
│   │       ├── decisions/
│   │       ├── approvals/
│   │       ├── policy/
│   │       └── audit/
│   ├── db/                       # repos, migrations, outbox, db client
│   │   ├── migrations/
│   │   └── src/
│   │       ├── repositories/
│   │       └── outbox/
│   ├── queue/                    # JobQueue/EventBus interfaces + DB dispatcher
│   │   └── src/
│   ├── observability/            # logger, audit writer, correlation
│   │   └── src/
│   ├── security/                 # auth, password hash, token, RBAC, policy engine
│   │   └── src/
│   └── config/                   # env schema, config loader
├── infra/
│   ├── docker-compose.yml        # PG + api (opcional, docker no confirmado)
│   ├── docker/
│   └── scripts/
├── docs/                         # existente
├── .env.example
├── .gitignore
├── package.json                  # workspaces root
├── tsconfig.base.json
└── README.md
```

**Reglas de dependencia:**
- `domain` no depende de db/http/queue.
- `application` depende de `domain` + interfaces (ports).
- `db/queue/security/observability` implementan ports.
- `apps` componen todo.
- `contracts` compartido, sin lógica de negocio.

## 13. Plan de implementación C02 (verificable)

> Solo ejecutar tras aceptación explícita del propietario del diseño y del ADR-009.

### Fase 1b implementada (módulos) — 2026-12-08

> Alcance: módulos de librería presentes en el repo, con tests locales por paquete. Esto **no** cierra criterios de aceptación de C02 ni implica integración end-to-end; el estado de CI no se declara aquí.

| Paquete | Módulos | Qué cubre |
|---|---|---|
| `packages/domain` | `primitives`, `state-machines`, `criteria`, `entities`, `events`, `outbox`, `commands` | IDs, errores y tenant guards; hash canónico de payload; máquinas de estado goal/plan/task/approval; evaluación de criterios de éxito; entidades y evaluaciones; envelope `event.v1`; registros de outbox; validación de comandos. |
| `packages/queue` | `OutboxDispatcher`, `WorkerRuntime`, puertos `OutboxStore`, `JobHandler`, `Queue`, `Worker` | Claim por lote con lease, routing por `event_type`, idempotencia por `eventId`, retry con backoff exponencial, dead-letter, heartbeat y parada graceful. |
| `packages/security` | `evaluatePolicy`/`evaluate`, `detectHighImpact`, `HIGH_IMPACT_CATEGORIES`; approvals (`ApprovalStore`, create/approve/reject/expire) | Policy determinista: deny sin auth y cross-tenant, require_approval para alto impacto, default seguro; aprobaciones con payload-hash binding, tenant scope, comprobación de pendiente/expiración. |
| `packages/application` | Puertos (`ClockPort`, `IdPort`, `OutboxPort`, repositorios, `PolicyPort`, `UnitOfWorkPort`) + use-cases `createGoal`, `createPlanForGoal`, `createTask`, `attachEvidence`, `evaluateTask`, `evaluateGoal`, `requestApproval`, `replanGoal` | Casos de uso OODA deterministas sobre puertos, sin acceso directo a DB. |
| `packages/db` | Migración `003_outbox_worker` (PG/SQLite) + repos `approvals.ts`, `outbox-worker.ts` | Columnas de lease/retry (`max_attempts`, `locked_at`, `locked_by`, `last_error`, `processed_at`) e índice de lock; adaptadores de los puertos de queue y approvals con tenant scoping. |

**Pendiente (no implementado o no verificado):**

- Integración API/DB end-to-end: `WorkerRuntime` y los endpoints de approvals/policy no están cableados en `apps/control-plane-api`; el flujo use-case → repo → outbox → worker no está probado de punta a punta.
- Tests E2E de Fase 5: goal→plan→task→evidence→evaluate→complete; require_approval→approve/reject; retry→dead_letter→replan; negativos cross-tenant.
- Criterios de aceptación / Definición de Done de C02: **sin cerrar**; estado criterio a criterio en [CAREER-02-ACCEPTANCE.md](./CAREER-02-ACCEPTANCE.md).
- Estado CI: no declarado; C02 sigue en curso.

**Evidencia local disponible:** tests por paquete en `packages/{domain,queue,security,application,db}/tests/` y `apps/control-plane-api/tests/`; comandos raíz `npm test` y `npm run test:integration` (`package.json`). Los resultados de ejecución no se afirman en este documento.

### Fase 0 — Bootstrap (prerrequisito)
| # | Tarea | Archivos/área | Verificación | Done |
|---|---|---|---|---|
| 0.1 | Confirmar aceptación propietario de C02 design + ADR-009 | docs | mensaje explícito | aceptación registrada |
| 0.2 | Inicializar monorepo TS/npm workspaces + tsconfig base + lint/test runner | `package.json`, `tsconfig.base.json`, `packages/*/package.json` | `npm install && npm run build && npm test` | build+test verdes |
| 0.3 | Config/env schema + `.env.example` + gitignore | `packages/config`, `.env.example` | test unit de config | no secrets en repo |
| 0.4 | Levantar PostgreSQL local (docker o nativo) y conexión | `infra/docker-compose.yml`, `packages/db` | conexión + `SELECT 1` | doc de arranque local |

### Fase 1 — Fundaciones de dominio y persistencia
| # | Tarea | Archivos/área | Verificación | Done |
|---|---|---|---|---|
| 1.1 | Tipos de dominio + errores + IDs + tenant scope | `packages/domain` | tests unit | invariantes básicas |
| 1.2 | Esquema DB/migraciones (tenants, users, memberships, goals, plans, tasks, task_attempts, decisions, evidence, approval_*, audit_events, outbox_events, jobs) | `packages/db/migrations` | migración up/down en PG | schema aplicado |
| 1.3 | Repositorios con tenant scoping obligatorio | `packages/db/src/repositories` | tests integración PG + test negativo cross-tenant | no hay query sin tenant |
| 1.4 | Outbox transaccional + publisher/dispatcher DB | `packages/db/src/outbox`, `packages/queue` | test: commit estado+outbox atómico | outbox funciona |
| 1.5 | Audit service append-only | `packages/application/audit` | test: evento escrito; no update/delete | audit trazable |

### Fase 2 — Policy/Approval/Auth
| # | Tarea | Archivos/área | Verificación | Done |
|---|---|---|---|---|
| 2.1 | Auth local-owner (bootstrap owner, login, session token) | `packages/security` | tests unit + integración | sesión válida |
| 2.2 | RBAC mínimo + middleware tenant scope | `packages/security`, `apps/control-plane-api/middleware` | tests: rol insuficiente/cross-tenant deny | 403/401 correctos |
| 2.3 | Policy engine MVP (reglas default) | `packages/application/policy` | tests unit por regla mandato (pagos/publicación/borrado/etc.) | decisiones correctas |
| 2.4 | Approval service (request/approve/reject/expire, payload_hash) | `packages/application/approvals` | tests: hash mismatch, expiry, actor no autorizado | invariantes OK |

### Fase 3 — CEO Core
| # | Tarea | Archivos/área | Verificación | Done |
|---|---|---|---|---|
| 3.1 | Goal service (create/get/list/cancel) | `packages/application/goals` | tests integración | CRUD + audit |
| 3.2 | Planning service (plan v1 desde goal+initial_tasks; versionado) | `packages/application/planning` | tests: DAG/deps/versión | plan inmutable |
| 3.3 | Task service (create/ready/dispatch/report/retry/cancel) | `packages/application/tasks` | tests: state machine, idempotencia | transiciones válidas |
| 3.4 | Evaluation service (criterios + evidencias) | `packages/application/evaluation` | tests: pass/fail/missing_evidence | no cierre sin evidencia |
| 3.5 | OODA coordinator + replan | `packages/application/goals/ooda` | tests: bloqueos, retry, replan, max_replans | ciclo trazable |
| 3.6 | Decision service | `packages/application/decisions` | tests append-only | decisiones registradas |

### Fase 4 — API HTTP
| # | Tarea | Archivos/área | Verificación | Done |
|---|---|---|---|---|
| 4.1 | Server + health + error handler estándar | `apps/control-plane-api` | test integración `/health` | responde |
| 4.2 | Endpoints goals/plans/tasks | routes | tests API integración | contratos cumplen |
| 4.3 | Endpoints approvals/policy/audit | routes | tests API | flujos OK |
| 4.4 | Idempotency-Key + request/correlation IDs | middleware | tests replay | no duplicados |

### Fase 5 — Verificación end-to-end y cierre
| # | Tarea | Archivos/área | Verificación | Done |
|---|---|---|---|---|
| 5.1 | Test E2E: goal→plan→tasks→report evidence→evaluate→complete | tests e2e | pasa en PG | criterio C02 |
| 5.2 | Test E2E: acción sensible → require_approval → approve → continúa | tests e2e | pasa | criterio C02/ADR-005 |
| 5.3 | Test E2E: fallo + retry + dead_letter + replan | tests e2e | pasa | criterio C02 |
| 5.4 | Test negativo cross-tenant (read/write) | tests integración | pasa | ADR-002 |
| 5.5 | Test: no completar sin evidencia | tests | pasa | regla core |
| 5.6 | Docs operativas (arranque local, env vars, límites, troubleshooting) | `docs/` | revisión | reproducible |
| 5.7 | Actualizar PROGRESS/DECISIONS con evidencia real | docs | evidencia de comandos/tests | solo si verificado |

### Orden de ejecución
`0.1 → 0.2 → 0.3 → 0.4 → 1.1 → 1.2 → 1.3 → 1.5 → 1.4 → 2.1 → 2.2 → 2.3 → 2.4 → 3.1 → 3.2 → 3.3 → 3.6 → 3.4 → 3.5 → 4.1 → 4.2 → 4.3 → 4.4 → 5.*`

### Definición de Done (C02)
- Todos los tests de fases 1-5 pasan en PostgreSQL local.
- Existe flujo trazable goal→plan→task→evidence→evaluation→complete.
- Existe flujo require_approval→approve/reject con payload_hash.
- Existe replan ante bloqueo/fallo.
- Ningún endpoint permite acceso cross-tenant (tests negativos).
- Audit events append-only para acciones de negocio/seguridad.
- Sin secretos en repo/logs.
- Documentación de arranque local reproducible.
- PROGRESS.md actualizado con evidencia real (no antes).

## 14. Riesgos y mitigaciones

| Riesgo | Impacto | Mitigación |
|---|---|---|
| Sin PostgreSQL disponible localmente | bloquea tests integración reales | confirmar en 0.4; fallback SQLite solo dev con tests marcados |
| Sobre-diseño antes de código | retraso | implementar mínimo por fases; no añadir abstracciones sin 2º uso |
| ModelGateway sin proveedor real | planificación "inteligente" limitada | MVP usa planning determinista por plantilla/initial_tasks; interfaz lista para C14 |
| Dispatcher DB polling insuficiente | latencia | aceptable MVP; interfaz JobQueue para broker en C03 |
| Auth local-owner mal usado en prod | riesgo seguridad | flag explícito, docs, hardening C25 |
| Fuga cross-tenant por error de query | crítico | tenant_id obligatorio en repos, tests negativos en CI local, revisión |
| Complejidad de state machines | bugs de transición | tabla de transiciones permitidas + tests por transición |

## 15. Aceptaciones requeridas del propietario (antes de codificar)

1. **Aceptar ADR-009** (stack MVP TS/Node + PostgreSQL + outbox DB + auth local-owner + sin docker obligatorio).
2. **Confirmar perfil DB local:** ¿habrá PostgreSQL disponible (instalación local o docker)? Si no, se usa SQLite solo para bootstrap dev con limitación explícita.
3. **Aceptar diseño C02** (este documento) como base de implementación.
4. **Confirmar prioridad MVP de planning:** ¿planning determinista desde `initial_tasks`/plantillas (sin LLM) es aceptable para C02? (recomendado: sí; LLM se integra después por ModelGateway).
5. **Confirmar modo auth inicial:** `local-owner` single-operator (recomendado para MVP local).

Sin estas aceptaciones, no se inicia implementación de código.
