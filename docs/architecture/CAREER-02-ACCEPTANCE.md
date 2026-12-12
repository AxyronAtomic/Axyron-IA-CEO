# Carrera 02 — Criterios de aceptación: AI CEO Core

- **Estado:** Verificación en curso (C02 **no cerrada**; este documento no la cierra)
- **Fecha:** 2026-12-08
- **Autor:** Documentación técnica (subagente)
- **Alcance:** `apps/control-plane-api/`, `packages/{domain,application,queue,security,db,config,contracts}` y tests presentes en el repo
- **Fuentes:** [CAREER-02-DESIGN.md](./CAREER-02-DESIGN.md), [ADR-009](../adr/ADR-009-mvp-runtime-stack-proposal.md), [ADR-010](../adr/ADR-010-outbox-worker-and-approvals-runtime.md)
- **No declara:** estado de CI, porcentajes de cobertura ni resultados de ejecución de tests

## 1. Propósito y método

Este documento deriva los criterios de aceptación de C02 del diseño técnico (§5 máquinas de estado, §6 OODA, §7 API, §9 evaluación de evidencias, §10 policy/approval, §13 plan y Definición de Done) y de los ADR-009/ADR-010, y registra el estado real de cada criterio contra el código y los tests presentes en el repositorio.

Estados usados:

- **Cumplido:** implementado y con evidencia verificable en el repo (código y test, o inspección directa del código).
- **Parcial:** existe implementación o cobertura, pero falta una parte del criterio o su verificación.
- **Pendiente:** no implementado, no cableado en la aplicación o sin evidencia.

La evidencia son rutas, endpoints y tests **presentes**. Este documento no afirma que los tests pasen ni que el CI esté verde: el resultado de ejecución no se ha verificado aquí. El entorno local Android/proot no es target de validación según el `README.md`; la verificación real corresponde a GitHub Actions (Linux x86_64) cuando se registre.

> Snapshot 2026-12-08. Actualización: `apps/control-plane-api/tests/c02.acceptance.test.ts` ya está trackeado en `main` (commit `121a6cc`) y su ejecución está registrada en CI #25 (success, https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48221221881); verificación local previa 64/64 tests.

## 2. Resumen

| Área | Cumplido | Parcial | Pendiente | Total |
|---|---:|---:|---:|---:|
| Goal lifecycle | 4 | 1 | 0 | 5 |
| Plan | 3 | 0 | 0 | 3 |
| Task | 6 | 0 | 0 | 6 |
| Goal evaluation | 0 | 2 | 0 | 2 |
| Policy y approvals | 4 | 2 | 0 | 6 |
| Outbox y worker | 3 | 1 | 0 | 4 |
| Audit | 3 | 0 | 0 | 3 |
| Auth y tenant guard | 2 | 1 | 0 | 3 |
| Idempotencia | 3 | 0 | 0 | 3 |
| Persistencia | 2 | 1 | 0 | 3 |
| Tests | 3 | 1 | 0 | 4 |
| Runtime, OODA y autonomía | 1 | 1 | 1 | 3 |
| **Total** | **34** | **10** | **1** | **45** |

Los conteos son de **criterios**, no de calidad global ni de cobertura de código. Un criterio con implementación de librería pero sin integración en la app se marca `Parcial`, no `Cumplido`.

## 3. Criterios de aceptación

### 3.1 Goal lifecycle

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| G-01 | Máquina de estados goal completa e invariantes de transición | `packages/domain/src/state-machines.ts` (`GOAL_TRANSITIONS`); test `packages/domain/tests/domain.test.ts` ("goal state transitions") | Cumplido | Cubre `draft`, `planned`, `in_progress`, `evaluating`, `pending_approval`, `blocked`, `replanning`, `completed`, `failed`, `cancelled`, `rejected`. |
| G-02 | Ciclo de vida ejecutable por API: `draft→planned→in_progress→evaluating→completed/failed/blocked` y `pending_approval` | `apps/control-plane-api/src/main.ts` (`POST /v1/goals/:id/transition`); `apps/control-plane-api/tests/lifecycle.test.ts` | Cumplido | El endpoint genérico de transición valida con la máquina de estados (400 status desconocido, 409 transición inválida, no-op mismo estado) y cubre `planned→in_progress→evaluating`, `pending_approval`, `cancel`, `rejected`, etc. Verificado en CI (commit `c889571`). |
| G-03 | Replanning: `failed/blocked/evaluating → replanning → planned` con plan nuevo | `packages/application/src/use-cases/replan-goal.ts`; tests `packages/application/tests/use-cases.test.ts` (replan) y `apps/control-plane-api/tests/api.v1.test.ts` ("application replan") | Cumplido | El límite de replans no se aplica (ver G-05). |
| G-04 | `goal.completed_at` solo en cierre validado | `packages/domain/src/entities.ts`; `packages/application/src/use-cases/evaluate-goal.ts`; `apps/control-plane-api/src/application-runtime.ts`; `apps/control-plane-api/tests/c02.acceptance.test.ts` | Cumplido | `evaluateGoal` marca `completed` solo tras validar criterios y tasks, y setea `completed_at` (persistido por el adapter). Verificado en CI (commit `bafb1c7`). |
| G-05 | Límites de goal: `max_replans`, `autonomy_level`, presupuesto | `apps/control-plane-api/src/main.ts`; `packages/config`; `apps/control-plane-api/tests/{lifecycle,governance}.test.ts` (CI, commit `28b3252`) | Parcial | `max_replans` (409 `MAX_REPLANS_EXCEEDED`), `autonomy_level` (approval requerida en replan para `supervised`/`semi_autonomous`) y `max_actions` (409 `BUDGET_EXCEEDED`) aplicados; el presupuesto monetario (`budget_max_usd`) solo se almacena (C02 no tiene modelo de costes). |

### 3.2 Plan

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| P-01 | Plan versionado e inmutable por versión | `packages/db/src/migrations/pg/001_init.sql` (`UNIQUE (tenant_id, goal_id, version)`); `main.ts` (supersede de plan previo) | Cumplido | La versión siguiente se calcula con `getNextPlanVersion`; cada cambio de plan crea fila nueva. |
| P-02 | Supersede en replan | `replan-goal.ts`; test aplicación (replan supersede) y test API ("application replan"); `c02.acceptance.test.ts` (replan) | Cumplido | Plan `active`/`draft` anterior pasa a `superseded`/`cancelled` y se activa `version+1`. |
| P-03 | Ciclo de vida de plan `completed`/`failed` ligado al goal | `state-machines.ts`; `packages/application/src/use-cases/evaluate-goal.ts`; `tests/c02.acceptance.test.ts` (CI, commit `95f2e0d`) | Cumplido | Al completar el goal el plan activo pasa a `completed`; al fallar, a `failed` (transiciones validadas). |

### 3.3 Task

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| T-01 | Máquina de estados task | `state-machines.ts` (`TASK_TRANSITIONS`); test de dominio | Cumplido | Incluye `pending_approval`, `queued`, `leased`, `running`, `succeeded`, `verified`, `dead_letter`. |
| T-02 | Evidencias por tarea (append-only, tenant-scoped) | `POST /v1/tasks/:id/evidence` (`main.ts`); repo `packages/db/src/repos/evidence.ts`; test API happy path | Cumplido | `content_hash` es opcional: si falta se calcula con `payloadHash({kind, uri_ref, task_id})`. No hay `ArtifactStore`: se guarda solo la referencia. |
| T-03 | Evaluación sin evidencia ⇒ 409 | `main.ts` (`EVIDENCE_REQUIRED`); `evaluate-task.ts`; tests API (legacy y application); `c02.acceptance.test.ts` | Cumplido | Código de error `EVIDENCE_REQUIRED`, HTTP 409. |
| T-04 | Transición inválida ⇒ 409 | `main.ts` (`pathForTask`); `evaluate-task.ts`; test API ("invalid task transition") | Cumplido | Código `INVALID_STATE_TRANSITION`, HTTP 409. |
| T-05 | Ciclo de ejecución de tarea: report/retry/cancel, leases e intentos | `packages/db/src/repos/task-attempts.ts`; `main.ts` (`/v1/tasks/:id/{lease,report,retry,cancel}`); `tests/task-execution.test.ts` (CI, commit `16cb9a0`) | Cumplido | Lease atómico desde `queued`, intento append-only al reportar, transición por máquina de estados, retry con `409 MAX_ATTEMPTS_EXCEEDED` y cancelación terminal. |
| T-06 | Evaluación determinista por criterios de tarea vía API | `apps/control-plane-api/src/main.ts` (task create con `success_criteria`, `POST /v1/tasks/:id/transition`, `POST /v1/tasks/:id/evaluate/application`); `apps/control-plane-api/tests/c02.acceptance.test.ts` (CI, commit `20992b4`) | Cumplido | Los criterios se declaran al crear la task, el estado se mueve por la máquina (`pending→ready→queued→leased→running`) y la evaluación de aplicación los evalúa de verdad (sin evidencia ⇒ 409 `EVIDENCE_REQUIRED`). |

### 3.4 Goal evaluation

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| E-01 | Evaluación agregada del goal por tareas y criterios | `evaluate-goal.ts`; tests de aplicación (completa/falla/evidencia requerida); `POST /v1/goals/:id/evaluate/application` | Parcial | Agrega `task_summary` y criterios y decide `completed/failed/blocked`; pero el goal solo alcanza `in_progress/evaluating` sembrando DB, no setea `completed_at` y no registra decisión de dominio. |
| E-02 | Registro de decisiones del CEO Core (`decisions`) | `packages/db/src/repos/decisions.ts`; `main.ts` (endpoint legacy de evaluación de tarea inserta decisión) | Parcial | Tabla y repo existen; el endpoint legacy inserta decisiones. Los use cases de evaluación/replan no registran decisión (solo outbox y audit). No hay Decision Service dedicado. |

### 3.5 Policy y approvals

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| A-01 | Policy engine determinista | `packages/security/src/policy.ts`; `packages/security/tests/security.test.ts` (reglas de policy) | Cumplido | Deny sin auth y cross-tenant, `require_approval` para alto impacto y default seguro. Las categorías del mandato están cubiertas por tests. |
| A-02 | Policy gate en creación/dispatch de tareas y `POST /v1/policies/evaluate` | `main.ts` (`assertPolicyAllows`, `/v1/policies/evaluate`); `application-runtime.ts` (`DbPolicy`); `tests/governance.test.ts` (CI, commit `95f2e0d`) | Cumplido | Crear task evalúa policy: deny ⇒ 403, require_approval ⇒ approval aprobado o 409; endpoint dry-run con cross-tenant ⇒ deny. |
| A-03 | Approval request/decision con payload-hash binding | `main.ts` (`/v1/approvals`, `/v1/approvals/:id/decision`); `packages/security/src/approvals.ts`; tests API y `c02.acceptance.test.ts` | Parcial | El mismatch de hash ⇒ 409 y approve/reject funcionan. Pero el hash persistido cubre tenant+subject+reason+requested_by (`application-runtime.ts`) y no `action_type` ni expiración, a diferencia de §10.3 del diseño. |
| A-04 | Tenant scope en approvals | repo `approvals.ts`; test API cross-tenant (403); test DB de approvals | Cumplido | Lecturas y escrituras filtran `tenant_id`; la decisión cross-tenant se rechaza en el guard.|
| A-05 | Expiración de aprobaciones | `expireApprovalRequest` (`security/approvals.ts`); `expireApprovals` + handler `axyron.approval.expiry_sweep.v1` (`apps/control-plane-api/src/worker.ts`); tests `worker.test.ts` | Parcial | Lógica y job de worker implementados y probados; el sweep periódico está desactivado por defecto (`sweepIntervalMs`) y la API aún no fija `expires_at` al crear la solicitud. |
| A-06 | Actor autorizado (owner/admin) para decidir | `main.ts` (`requireRole` en la decisión); `tests/rbac.test.ts` (CI, commit `28b3252`) | Cumplido | La decisión de approval exige rol `owner`/`admin` desde membership activa (403 para operator/viewer). |

### 3.6 Outbox y worker

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| O-01 | Outbox transaccional: estado de dominio + evento en la misma transacción | `packages/application/src/use-cases/*` (`uow.run`); `main.ts` (`db.transaction`); `tests/governance.test.ts` (CI, commit `685d3a1`) | Cumplido | Test de rollback: una mutación rechazada (409) no deja eventos de outbox ni audit persistidos. |
| O-02 | Worker/dispatcher: lease, routing, idempotencia, retry/backoff, DLQ, heartbeat y stop | `packages/queue/src/dispatcher.ts`, `worker.ts`; tests de `packages/queue`; test DB del outbox worker | Cumplido | Librería probada con store in-memory y adaptador SQLite. Entrega at-least-once; heartbeat best-effort; sin `SKIP LOCKED` (ADR-010).|
| O-03 | Worker cableado en la app: proceso, handlers y job periódico `goal.evaluate` | `apps/control-plane-api/src/worker.ts`, `worker-main.ts`, `main.ts` (`startServer({worker})`), tests `worker*.test.ts`, `in-process-worker.test.ts` (CI, commit `cdb079b`) | Parcial | Entrypoint de proceso e in-process con config/env, señales, stop graceful, handlers OODA reales, sweep de expiración y retry/DLQ. Falta: scheduler/despliegue real con supervisión y activación por defecto del sweep. |
| O-04 | Operación de dead-letter (reproceso, alerting) | `packages/db/src/repos/outbox-worker.ts` (`requeueOutboxEvent`); `main.ts` (`POST /v1/outbox/:id/reprocess`); `tests/outbox.admin.test.ts` (CI, commit `685d3a1`) | Cumplido | Reproceso manual por owner/admin con tenant scope y auditoría. Alerting queda como mejora operativa, no como criterio funcional. |

### 3.7 Audit

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| U-01 | Audit append-only | migraciones `001_init` (triggers PG/SQLite); test DB; test API | Cumplido | `UPDATE`/`DELETE` rechazados por trigger. |
| U-02 | Tenant scoping de audit | `listAuditEventsByTenant`; `GET /v1/audit`; test API | Cumplido | Guard de tenant en lectura y eventos escritos con tenant. Nota: `authorization` se escribe siempre `allow`; no se auditan denegaciones de policy. |
| U-03 | Hash chain de audit | `packages/db/src/repos/audit.ts`; `tests/audit_chain.test.ts` (CI, commit `95f2e0d`) | Cumplido | `prev_hash`/`event_hash` calculados por tenant (sha256 del evento canónico encadenado); test de eslabonamiento y cadena separada por tenant. |

### 3.8 Auth y tenant guard

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| S-01 | Auth local-owner (bearer) | `packages/security/src/index.ts` (`LocalOwnerIdentityProvider`); test de security; test API 401 | Cumplido | Token único inyectado por configuración; sin proveedor externo. |
| S-02 | Tenant guard: header requerido, mismatch 403, sin fuga cross-tenant | `assertTenantAccess`; tests API de aislamiento y de endpoints application | Cumplido | Header/query mismatch y cross-tenant ⇒ 403 antes del lookup. |
| S-03 | Login/sesión emitida y RBAC por rol | `main.ts` (`resolveMembershipRole`, `requireRole`); `memberships`; `tests/rbac.test.ts` (CI, commit `28b3252`) | Parcial | RBAC por rol activo implementado (lectura para todos, mutaciones operator+, decisiones/replan owner/admin, agent_service limitado). Falta login/emisión de sesión real: el token local-owner es estático. |

### 3.9 Idempotencia

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| I-01 | Idempotencia de mutaciones HTTP: replay y 409 con payload distinto | `main.ts` (helpers de idempotencia); `tests/{api.v1,idempotency}.test.ts` (CI, commit `16cb9a0`) | Cumplido | Aplicada a las rutas de mutación (incluido `POST /v1/outbox/:id/reprocess`), con replay y conflicto por payload distinto verificados. |
| I-02 | Idempotencia de tareas por `idempotency_key` | `UNIQUE (tenant_id, idempotency_key)`; `getTaskByIdempotencyKey`; `tests/idempotency.test.ts` (CI, commit `16cb9a0`) | Cumplido | Repetir la creación con la misma clave devuelve la task existente (200) sin duplicar. |
| I-03 | Idempotencia de eventos en el worker (`event_id`) | `dispatcher.ts`; tests de queue y del store DB | Cumplido | Duplicados ya procesados se marcan `done` sin re-ejecutar el handler. |

### 3.10 Persistencia

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| D-01 | SQLite dev: adaptador + migraciones 001-003 | `packages/db/src/adapters/sqlite.ts`; `migrations/sqlite/*`; tests DB y API | Cumplido | Perfil por defecto `DB_PROFILE=local-sqlite`. |
| D-02 | Esquema PG portable | `packages/db/src/migrations/pg/001-003`; `adapters/pg.ts`; `packages/db/tests/pg.integration.test.ts`; step CI "Test PostgreSQL integration" (servicio postgres:16) | Cumplido | Verificado en GitHub Actions (run https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48315729551, commit `e70d4c3`): migraciones 001-003 aplicadas en PG real, repos tenant-scoped, audit append-only y outbox claim/done. Corregido bug real: `authorization` es palabra reservada en PG (columna citada). No cubre la API completa contra PG. La API smoke también corre contra PG (commit `893a678`). |
| D-03 | Invariantes cross-tenant (FK/validación + tests) | guards en repos y use cases; tests DB y API | Parcial | Hay tenant scoping en queries y tests negativos de lectura; no hay constraint DB que impida FK entre tenants ni matriz de tests de escritura cross-tenant para todas las tablas. |

### 3.11 Tests

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| X-01 | Unit tests por paquete | `packages/{domain,queue,security,application}/tests/*.test.ts` | Cumplido | Cubren máquinas de estado, policy, approvals, use cases y worker/dispatcher. |
| X-02 | Integración DB/API | `packages/db/tests/db.integration.test.ts`, `outbox_worker_and_approvals.test.ts`, `pg.integration.test.ts`, `apps/control-plane-api/tests/api.v1.test.ts`, `api.pg.test.ts` | Parcial | API v1 smoke verificada en SQLite y PostgreSQL (CI, commit `893a678`); el worker OODA sigue probándose solo sobre SQLite. |
| X-03 | E2E Fase 5: goal completo, aprobación→continuación, retry→DLQ→replan, cross-tenant | `apps/control-plane-api/tests/c02.acceptance.test.ts`, `approval.flow.test.ts`, `worker.test.ts`, `api.pg.test.ts`, `worker.pg.test.ts` (CI, commit `cdb079b`) | Cumplido | Cubiertos OODA completo por API, continuación tras aprobación, retry→dead_letter→replan y aislamiento cross-tenant; API y worker también corren contra PostgreSQL en CI. No incluye un despliegue real ni LLM (fuera de C02). |
| X-04 | CI que valide C02 | `.github/workflows/ci.yml` (lint, typecheck, build, test SQLite, PG integration, PG API+worker, E2E) | Cumplido | Verificado en CI con servicio `postgres:16`, suite completa en SQLite y smoke/E2E sobre PostgreSQL (commits `893a678`..`685d3a1`). |

### 3.12 Runtime, OODA y autonomía

| ID | Criterio | Evidencia | Estado | Nota |
|---|---|---|---|---|
| R-01 | OODA coordinator (observe/orient/decide/act) en ejecución | `packages/application/src/ooda.ts`; `tests/ooda.test.ts` (CI, commit `16cb9a0`) | Cumplido | Coordinador determinista: decide noop/evaluar/replan/esperar approval y ejecuta solo evaluación segura; replan se emite como recomendación. |
| R-02 | Autonomía real: dispatch automático, política, presupuesto y approvals en el flujo | `worker.ts`/`main.ts` (worker in-process), `main.ts` (límites/autonomy/approvals); CI commit `28b3252` | Parcial | Hay dispatch automático configurable, presupuesto `max_actions`, autonomy gating y approvals con continuación; falta policy completa en todos los flujos y un scheduler desplegado con supervisión. |
| R-03 | LLM / ModelGateway | `packages/contracts/src/index.ts` (stub) | Pendiente | **Fuera de alcance C02** por diseño (§3 y ADR-009 §12): se define la interfaz y se integra en C14+. No hay `ModelGateway` ni proveedor.|

## 4. Contraste con la Definición de Done (diseño §13)

| Criterio de Done | Estado | Evidencia / criterio relacionado |
|---|---|---|
| Todos los tests de fases 1-5 pasan en PostgreSQL local | Pendiente | D-02: no hay tests contra PostgreSQL en el repo. |
| Flujo trazable goal→plan→task→evidence→evaluation→complete | Parcial | E-01, X-03: cubierto por suite HTTP sobre SQLite con siembra directa de estados. |
| Flujo `require_approval→approve/reject` con `payload_hash` | Parcial | A-03, A-05: approve/reject sí; no hay continuación automática ni expiración programada. |
| Replan ante bloqueo/fallo | Cumplido | G-03, P-02. |
| Ningún endpoint permite acceso cross-tenant | Parcial | S-02, D-03: tests de lectura y approvals; sin matriz completa de escritura. |
| Audit events append-only para acciones de negocio/seguridad | Cumplido | U-01, U-02. |
| Sin secretos en repo/logs | Parcial | `npm run lint` hace escaneo básico (`infra/scripts/check-no-secrets.mjs`); no es una auditoría completa. |
| Documentación de arranque local reproducible | Parcial | `README.md` documenta comandos; el perfil PostgreSQL local no está verificado y el entorno Android/proot no es target. |
| PROGRESS.md actualizado con evidencia real | No evaluado | Fuera del alcance de este documento; no se modifica `docs/PROGRESS.md`. |

## 5. Pendiente explícito

- **Worker OODA en ejecución dentro de la app:** existe el entrypoint ejecutable y probado (`worker.ts`, O-03 parcial), pero no un proceso/scheduler desplegado que lo ejecute (R-01).
- **Autonomía real:** no existe (R-02); hoy los flujos son endpoints manuales con estados sembrados en tests.
- **LLM / ModelGateway:** fuera de C02 (R-03); se integra en C14+.
- **Expiración de approvals:** lógica en librería, sin job que la ejecute (A-05).
- **PostgreSQL:** capa DB verificada en CI (D-02 cumplido); falta la API/worker end-to-end contra PG.
- **E2E de Fase 5 completos:** ausentes como suite cerrada; la suite de aceptación actual es parcial y ya está trackeada y verificada en CI #25 (X-03).
- **RBAC y sesión:** roles modelados pero no aplicados (S-03, A-06).
- **Puertos ADR-006 (`ArtifactStore`, `SecretProvider`, `ModelGateway`, `JobQueue` como adaptador de app):** solo hay referencias parciales; no hay implementaciones cableadas.

## 6. Conclusión

C02 **no está cerrada**. La capa de dominio, policy, approvals y worker/dispatcher tiene implementación de librería con tests; la integración end-to-end en la aplicación, el OODA en ejecución, la autonomía y la verificación en PostgreSQL siguen pendientes. Ningún criterio de este documento debe interpretarse como "CI verde": el estado se ha derivado de código y tests presentes, no de ejecuciones.
