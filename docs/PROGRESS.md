# Progreso verificable

**Estado:** C01 diseño aceptado. C02 en implementación avanzada (Fase 0 + Fase 1a + Fase 1b completa a nivel de módulos, worker con proceso e in-process, RBAC, límites, tareas con lease/report/retry/cancel, coordinador OODA, PostgreSQL en CI) con **CI verde** en main (commit `16cb9a0`, run https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48929084192, 2026-12-12). C02 sigue **en curso**: criterios de aceptación en `docs/architecture/CAREER-02-ACCEPTANCE.md`; faltan sesión/login real, presupuesto monetario, policy completa y despliegue supervisado.  
**Carrera activa:** Carrera 02 — AI CEO Core.  
**Funcionalidad de producto implementada y verificada:** 0% (hay módulos/slice técnico verificados en CI, pero no se declara % funcional de producto hasta cerrar criterios de aceptación de C02 end-to-end e integración real).  
**Despliegue de producción:** no iniciado.

## Estado de carreras
| Carrera | Estado | Evidencia |
|---|---|---|
| 01 — Arquitectura y diseño del sistema | Diseño aceptado por propietario (2026-12-06). Implementación: N/A (carrera documental). | `docs/architecture/C4_CONTEXT_CONTAINER.md`, `docs/architecture/COMPONENTS_AND_FLOWS.md`, `docs/architecture/SERVICE_CATALOG.md`, `docs/architecture/CONTRACTS.md`, `docs/architecture/DOMAIN_MODEL.md`, `docs/architecture/THREAT_MODEL.md`, `docs/architecture/EVOLUTION_PLAN.md`, `docs/adr/README.md`, `docs/adr/ADR-001`..`ADR-009` |
| 02 — AI CEO Core | En implementación. Fase 0 + Fase 1a verificadas (CI #10). Fase 1b integrada: módulos domain/queue/security + use-cases application + repos approvals/outbox-worker en db + adapters y endpoints `/v1` (replan, approvals, evaluate/application) en API con tests E2E de esos endpoints y suite de aceptación OODA (CI #25 verde, 64 tests). Criterios de aceptación: 18 cumplidos / 15 parciales / 12 pendientes (`CAREER-02-ACCEPTANCE.md`). Pendiente: worker OODA en ejecución real en la app y cierre de criterios parciales/pendientes. | `docs/architecture/CAREER-02-DESIGN.md`, `docs/adr/ADR-009-mvp-runtime-stack-proposal.md`, `docs/adr/ADR-010-outbox-worker-and-approvals-runtime.md`, `apps/control-plane-api/`, `packages/*`, `.github/workflows/ci.yml`, CI #10 https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/47944030091 (`249c6b3`), CI #14 https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48084187153 (`3770d8d`), CI #23 https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48215267738 (`983ff51`) |
| 03 — Infraestructura híbrida | Pendiente | No iniciada |
| 04 — Entorno autónomo de ejecución | Pendiente | No iniciada |
| 05 — Repositorios y fábrica de desarrollo | Pendiente | No iniciada |
| 06 — Herramientas, MCP y Skills | Pendiente | No iniciada |
| 07 — Memoria empresarial | Pendiente | No iniciada |
| 08 — Orquestación multiagente | Pendiente | No iniciada |
| 09 — Equipo directivo y departamentos | Pendiente | No iniciada |
| 10 — Fábrica autónoma de software | Pendiente | No iniciada |
| 11 — Administración multiempresa | Pendiente | No iniciada |
| 12 — Inteligencia financiera | Pendiente | No iniciada |
| 13 — Marketing, ventas y clientes | Pendiente | No iniciada |
| 14 — Creación autónoma de negocios | Pendiente | No iniciada |
| 15 — Chrome Browser Intelligence | Pendiente | No iniciada |
| 16 — Desktop Vision & Computer Use | Pendiente | No iniciada |
| 17 — Social Media Intelligence | Pendiente | No iniciada |
| 18 — Web Monitoring & Competitive Intelligence | Pendiente | No iniciada |
| 19 — AI Voice & Audio Generation | Pendiente | No iniciada |
| 20 — AI Image Generation & Design | Pendiente | No iniciada |
| 21 — AI Video Generation & Production | Pendiente | No iniciada |
| 22 — Panel ejecutivo web | Pendiente | No iniciada |
| 23 — Chat privado y comunicación | Pendiente | No iniciada |
| 24 — Autonomía avanzada | Pendiente | No iniciada |
| 25 — Seguridad, auditoría y producción | Pendiente | No iniciada |

## Detalle C02

### Evidencia CI previa (verde)
- Run #2 (GitHub Actions, CI): https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/47750568412
- Commit: `6ed0ebb` (`fix(ci): add pg types for typecheck`)
- Estado: **success** (2026-12-06). Valida bootstrap: install/typecheck/build/tests en Ubuntu + Node 22.

### Fase 1a verificada en CI (verde)
- CI #10 (GitHub Actions): https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/47944030091 — **success** (commit `249c6b3`, 2026-12-07). Cubre typecheck/build/tests.
- Auth local-owner mínimo: `LocalOwnerIdentityProvider` (bearer token desde env/config) + guard de tenant (`x-tenant-id` debe coincidir con `LOCAL_OWNER_TENANT_ID`); 401 missing/invalid auth, 403 tenant faltante/cross-tenant.
- API `/v1` (node:http): `POST /v1/goals`, `GET /v1/goals`, `GET /v1/goals/:id`, `POST /v1/goals/:id/plans`, `POST /v1/plans/:id/tasks`, `POST /v1/goals/:id/tasks`, `POST /v1/tasks/:id/evidence`, `POST /v1/tasks/:id/evaluate`, `GET /v1/audit?tenant=...`.
- Evaluación determinista: `manual_attestation` / `task_status`; **no completa/evalúa positivo sin evidencia** (`409 EVIDENCE_REQUIRED`). Evaluación fail desde estado terminal inválido => `409 INVALID_STATE_TRANSITION`.
- Idempotencia: `Idempotency-Key` en POST mutaciones con tabla `idempotency_keys` (hash de payload canónico; replay/conflict).
- Wiring transaccional: mutaciones usan transacción DB donde aplica; escriben `audit_events` + `outbox_events` (`axyron.<entity>.<action>.v1`, schema `1.0`).
- State machines de dominio aplicadas en transiciones (goal/plan/task). Transición inválida => `409`.
- Repos DB añadidos: `evidence`, `decisions`, `idempotency`; migración `002_idempotency` (SQLite/PG).
- Config: `LOCAL_OWNER_TOKEN`, `LOCAL_OWNER_TENANT_ID/USER_ID/EMAIL`, `LOCAL_SESSION_SECRET` (opcional) en `.env.example` y loader/redacción de logs.
- Tests (node:test, SQLite temporal): happy path goal→plan→task→evidence→evaluate; tenant isolation 401/403 sin leak; transición inválida 409; append-only audit (superficie sin delete/update) y audit scoped; no completar sin evidencia; idempotency replay/conflict. Ajuste health test para nuevo config.

### No implementado todavía (siguientes slices C02)
- Login/session/token issuance real (solo bearer local-owner por env en este slice).
- RBAC completo por membership/roles (guard mínimo owner/tenant).
- Goal planner/orchestrator real y replan automático.
- Job queue/worker/leases/retries/DLQ runtime.
- Approval gate enforcement end-to-end (solo modelo/estado base).
- Audit hash-chain/verificación criptográfica y evidence store real (S3/objeto).
- UI/panel y canales externos.

## Regla de cálculo
El porcentaje global se calcula a partir de criterios funcionales completados y verificados, ponderados por alcance. No sumar documentación, planes, commits cosméticos, mocks ni tareas no verificadas como progreso funcional.

## Historial
- 2026-12-12: C02: policy gate en creación de tasks + `POST /v1/policies/evaluate`, hash chain de audit (`prev_hash`/`event_hash` por tenant) y cierre del plan activo (`completed`/`failed`) ligado al goal. Local: 96 tests (93 pass, 3 skip PG). **CI verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48924696822 (commit `95f2e0d`, success).
- 2026-12-12: C02: ciclo de ejecución de tareas (`lease`/`report`/`retry`/`cancel` con intentos append-only), idempotencia de creación de tasks y del reproceso de outbox, y coordinador OODA determinista (`packages/application/src/ooda.ts`: decide evaluar/replan/esperar y ejecuta solo evaluación segura). Local: build OK y 104 tests (101 pass, 3 skip PG). **CI verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48929084192 (commit `16cb9a0`, success).
- 2026-12-12: C02 operación de outbox: `POST /v1/outbox/:id/reprocess` (owner/admin) reintroduce eventos `dead_letter`/`failed` a `pending` (attempts 0), con tenant scope, RBAC y auditoría; test de atomicidad de outbox en mutación fallida (sin eventos de outbox/audit residuales). Local: 94 tests (91 pass, 3 skip PG). **CI verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48921957689 (commit `685d3a1`, success).
- 2026-12-12: C02 governance: RBAC por membership (`owner/admin/operator/viewer/agent_service`; viewer solo lectura, approvals/replan owner/admin), límite `constraints.max_actions` aplicado a la creación de tasks (409 `BUDGET_EXCEEDED`) y `autonomy_level` aplicado al replan (`supervised`/`semi_autonomous` exigen approval aprobada; 409 `APPROVAL_REQUIRED`). Tests `rbac.test.ts` y `governance.test.ts`. Local: 93 tests (90 pass, 3 skip PG). **CI verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48918311413 (commit `28b3252`, success).
- 2026-12-11: C02 punto (1)+(4): worker PG en CI (`worker.pg.test.ts`, ejecutado junto a `api.pg.test.ts` con concurrencia 1), test de recuperación retry→dead-letter→replan, y worker OODA in-process arrancable desde `startServer({ worker })` (env `AXYRON_WORKER_IN_PROCESS`, poll/sweep configurables, stop al cerrar). Local: build OK y 89 tests (86 pass, 3 skip PG sin URL). **CI verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48893577849 (commit `cdb079b`, success).
- 2026-12-11: C02: `completed_at` se fija al completar un goal desde `evaluateGoal` (dominio + adapter DB) y el endpoint de replan aplica el límite `max_replans` de config (409 `MAX_REPLANS_EXCEEDED`). Tests nuevos de ciclo de replan agotado y assert de `completed_at`. Local: build OK y 86 tests (84 pass, 2 skip PG). **CI verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48885454501 (commit `bafb1c7`, success).
- 2026-12-11: La API acepta `success_criteria` y `risk_level` al crear tasks (plan inicial y endpoints de tasks), y la suite de aceptación C02 se conduce por API (`/transition` de goal/task, `/goals/:id/evidence`), quedando un único seed directo para el goal `failed` tras `completed` (estado terminal). Local: build OK y 85 tests (83 pass, 2 skip PG). **CI verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48882042021 (commit `20992b4`, success).
- 2026-12-06: repositorio inspeccionado; rama `main` confirmada; documentación fundacional creada. No se ha iniciado implementación de producto.
- 2026-12-06: Carrera 01 (Arquitectura y diseño) — entregables documentales creados (C4, componentes/flujos, catálogo de servicios, contratos, modelo de dominio, threat model, plan de evolución, ADR-001..008). Verificación: revisión de coherencia documental interna; sin pruebas de runtime porque no existe implementación. Progreso funcional de producto: 0%. Estado: pendiente de revisión/aceptación del propietario.
- 2026-12-06: **Aceptación del propietario (C01)** — el propietario aceptó explícitamente el diseño de Carrera 01 ("asepto el diseño puedes abansar con la siguiente carrera"). Registro administrativo: C01 queda como diseño aceptado. **No cambia el progreso funcional de producto (sigue 0%)** porque no hay código implementado/verificado. Siguiente paso autorizado por propietario: avanzar a Carrera 02 (diseño/plan), sujeto a aceptación del plan antes de codificar.
- 2026-12-06: C02 bootstrap técnico (Fase 0/Fase 1 inicial) preparado en repo: monorepo TS, schema/migraciones SQLite+PG, repos DB mínimos, API health, tests node:test, scripts de migración/no-secrets/copy-migrations, workflow CI. Verificación local de ejecución no realizada por limitación del entorno (node/npm no confiables en Android/proot); pendiente CI GitHub Actions como evidencia real. Progreso funcional de producto: 0%.
- 2026-12-06: C02 CI #2 verde (https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/47750568412, commit `6ed0ebb`). Fase 1a slice vertical mínimo implementado en código (auth local-owner+tenant guard, API /v1 goals/plans/tasks/evidence/evaluate/audit, idempotency, audit/outbox wiring, state machines, tests node:test). Verificación local no ejecutada (no npm/node runtime confiable en este entorno); pendiente CI verde del commit.
- 2026-12-07: C02 Fase 1a llevada a CI verde tras correcciones iterativas (typecheck/ts exactOptionalPropertyTypes/bootstrap tenant-user/FK/validación transición). **CI #10 verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/47944030091 (commit `249c6b3`, success). Slice verificado: auth+tenant guard, CRUD mínimo goals/plans/tasks, evidence+evaluación determinista, audit append-only, outbox events, idempotency, tests node:test en Linux x86_64 Actions. C02 sigue en curso (no completada).
- 2026-12-11: Suite smoke de la API contra PostgreSQL en CI (`apps/control-plane-api/tests/api.pg.test.ts` + step dedicado con servicio `postgres:16`): reset de esquema, auth local-owner, goal→plan→task→evidence→evaluate y auditoría sobre PG real. Local: 85 tests (83 pass, 2 skip sin PG). **CI verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48872537264 (commit `893a678`, success).
- 2026-12-09: Añadidos endpoints de ciclo de vida reales (`POST /v1/goals/:id/transition`, `POST /v1/tasks/:id/transition`, `POST /v1/goals/:id/evidence`) con máquinas de estado, tenant guard, idempotencia y auditoría; y expiración de approvals en el worker (`expireApprovals`, handler `axyron.approval.expiry_sweep.v1`, sweep opcional por ciclo). Verificación local: build OK y 84 tests (83 pass, 1 skip). **CI verde** (build-and-test incl. PostgreSQL): https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48371699184 (commit `c889571`, success).
- 2026-12-09: C02 ampliada con (1) proceso worker `apps/control-plane-api/src/worker-main.ts` (config/env, señales, stop graceful, cierre DB) y scripts; (2) continuación atómica tras decisión de aprobación: goal/task en `pending_approval` → `planned`/`ready` al aprobar y `rejected` al rechazar, con auditoría; (3) **PostgreSQL real en CI**: servicio `postgres:16` + `packages/db/tests/pg.integration.test.ts` (migraciones 001-003, repos tenant-scoped, audit append-only, outbox claim/done). Bug real encontrado y corregido: `authorization` es palabra reservada en PG (columna citada en migración y repo). Verificación local: build OK y 78 tests (77 pass, 1 skip PG sin URL). **Verificado en Actions**: run https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48315729551 (commit `e70d4c3`) success con el step de PostgreSQL.
- 2026-12-09: Worker OODA outbox implementado en `apps/control-plane-api/src/worker.ts` (`startOutboxWorker` sobre `WorkerRuntime`+`OutboxDispatcher`): handler `axyron.task.evaluated.v1` → `evaluateGoal` (con `EVIDENCE_REQUIRED` ⇒ skipped), handler `axyron.goal.evaluated.v1` → decisión de recomendación de replan, y eventos sin handler ⇒ retry/DLQ. Tests deterministas `worker.test.ts` (4). Verificación local: build OK y 68/68 tests. **CI #27 verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48227851520 (commit `62cf84e`, success). Criterio O-03 actualizado a Parcial (falta proceso/scheduler desplegado).
- 2026-12-09: Suite de aceptación E2E C02 (`apps/control-plane-api/tests/c02.acceptance.test.ts`) añadida y verificada: OODA determinista completo (goal→plan→tasks→evidence→evaluate task/goal hasta `completed`), approval gate con binding, replan versionado y observabilidad (audit + 9 tipos de evento outbox). Verificación local 64/64 y **CI #25 verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48221221881 (commit `121a6cc`, success). Además, criterios de aceptación documentados en `docs/architecture/CAREER-02-ACCEPTANCE.md` (45 criterios: 18 Cumplido, 15 Parcial, 12 Pendiente) y ADR-010 registrado.
- 2026-12-09: Cobertura E2E añadida para los endpoints de aplicación (`evaluate/application` task, `replan`, `approvals` request/decision con binding de hash y aislamiento de tenant). Los tests siembran estado vía DB real cuando el flujo público aún no lo permite y verifican contratos de error (409 EVIDENCE_REQUIRED, 409 INVALID_STATE_TRANSITION, 409 APPROVAL_PAYLOAD_MISMATCH, 403 cross-tenant). Verificación local `npm test`: 60/60 pass. **CI #23 verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48215267738 (commit `983ff51`, success).
- 2026-12-08: C02 Fase 1b completada a nivel de módulos e integración API/DB básica. Añadidos: use-cases OODA en `packages/application` (+tests), repos `approvals`/`outbox-worker` y migración `003_outbox_worker` en `packages/db` (+tests), adapters DB de los ports de aplicación y endpoints `/v1` nuevos (`/v1/goals/:id/replan`, `/v1/approvals`, `/v1/approvals/:id/decision`, `/v1/tasks/:id/evaluate/application`, `/v1/goals/:id/evaluate/application`) en `apps/control-plane-api`. Corregidos fallos reales: reutilización de placeholders SQL en SQLite (outbox-worker), doble instancia de módulo domain en tests (import por nombre de paquete), parameter properties TS incompatibles con strip-only. Verificación local real: `tsc -b` OK, `npm test` 56/56 pass. **CI #21 verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48175598053 (commit `cdce998`, success). Pendiente: cobertura E2E de los endpoints nuevos y worker OODA real.
- 2026-12-08: C02 Fase 1b (módulos) integrada en `main` y llevada a CI verde. CI #12 falló por typecheck (`exactOptionalPropertyTypes` en queue dispatcher, `7f71b22`); CI #13 falló en tests (clock de tests queue + regla `publish_sensitive` en policy, `a9d4085`); fixes mínimos aplicados. **CI #14 verde**: https://github.com/AxyronAtomic/Axyron-IA-CEO/actions/runs/48084187153 (commit `3770d8d`, success). Verificado en CI: build/typecheck/tests incluyendo módulos domain (refactor), queue (dispatcher/worker/outbox ports+tests) y security (policy+approvals+tests). Pendiente: use-cases application, integración API/DB/OODA real y criterios de aceptación C02 end-to-end.
