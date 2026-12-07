# Progreso verificable

**Estado:** C01 diseño aceptado. C02 diseño aceptado por propietario (2026-12-06). C02 Fase 0/Fase 1 bootstrap técnico implementado en código local y pendiente de evidencia CI verde en GitHub Actions.  
**Carrera activa:** Carrera 02 — AI CEO Core.  
**Funcionalidad de producto implementada y verificada:** 0% (no se cuenta como progreso funcional de producto hasta CI verde y evidencia de criterios C02).  
**Despliegue de producción:** no iniciado.

## Estado de carreras
| Carrera | Estado | Evidencia |
|---|---|---|
| 01 — Arquitectura y diseño del sistema | Diseño aceptado por propietario (2026-12-06). Implementación: N/A (carrera documental). | `docs/architecture/C4_CONTEXT_CONTAINER.md`, `docs/architecture/COMPONENTS_AND_FLOWS.md`, `docs/architecture/SERVICE_CATALOG.md`, `docs/architecture/CONTRACTS.md`, `docs/architecture/DOMAIN_MODEL.md`, `docs/architecture/THREAT_MODEL.md`, `docs/architecture/EVOLUTION_PLAN.md`, `docs/adr/README.md`, `docs/adr/ADR-001`..`ADR-009` |
| 02 — AI CEO Core | Diseño aceptado (2026-12-06). Fase 0/Fase 1 bootstrap en curso (monorepo, schema/migraciones, health/config/logger, repos DB mínimos, tests, CI). **Pendiente evidencia CI verde**. | `docs/architecture/CAREER-02-DESIGN.md`, `docs/adr/ADR-009-mvp-runtime-stack-proposal.md`, `apps/control-plane-api/`, `packages/*`, `infra/scripts/`, `.github/workflows/ci.yml` |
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

## Detalle C02 (bootstrap actual)

Implementado en repo (pendiente validación CI):
- Monorepo npm workspaces + TS strict (`NodeNext`, `--experimental-strip-types` en runtime de dev/test).
- Paquetes: `config`, `observability`, `domain`, `contracts` (stub), `db`, `queue` (stub), `security` (stub), `application` (stub).
- DB: adaptadores SQLite/PG, factory por `DB_PROFILE`, migraciones SQL SQLite/PG `001_init` (append-only triggers para audit/attempts/decisions/evidence/approval_decisions).
- Repos DB mínimos: tenants, plans, goals, tasks, audit, outbox.
- API control-plane: `GET /health` con `request-id`/`correlation-id`.
- Tests: dominio (transiciones/tenant guard/hash/validación criterios), DB integración SQLite (migración + tenant scope + append-only), API health.
- Scripts: `infra/scripts/migrate.ts`, `infra/scripts/migrate.mjs`, `infra/scripts/check-no-secrets.mjs`, `infra/scripts/copy-migrations.mjs`.
- CI: `.github/workflows/ci.yml` (Ubuntu, Node 22, install/typecheck/build/test).

No implementado todavía (siguientes slices C02):
- Auth local-owner real (login/session/token), RBAC enforcement.
- API CRUD goals/plans/tasks + state machine endpoints.
- Goal planner y orchestrator real.
- Job queue/worker/leases/retries/DLQ runtime.
- Approval gate enforcement end-to-end.
- Audit hash-chain/verificación y evidence store real.
- UI/panel y canales externos.

## Regla de cálculo
El porcentaje global se calcula a partir de criterios funcionales completados y verificados, ponderados por alcance. No sumar documentación, planes, commits cosméticos, mocks ni tareas no verificadas como progreso funcional.

## Historial
- 2026-12-06: repositorio inspeccionado; rama `main` confirmada; documentación fundacional creada. No se ha iniciado implementación de producto.
- 2026-12-06: Carrera 01 (Arquitectura y diseño) — entregables documentales creados (C4, componentes/flujos, catálogo de servicios, contratos, modelo de dominio, threat model, plan de evolución, ADR-001..008). Verificación: revisión de coherencia documental interna; sin pruebas de runtime porque no existe implementación. Progreso funcional de producto: 0%. Estado: pendiente de revisión/aceptación del propietario.
- 2026-12-06: **Aceptación del propietario (C01)** — el propietario aceptó explícitamente el diseño de Carrera 01 ("asepto el diseño puedes abansar con la siguiente carrera"). Registro administrativo: C01 queda como diseño aceptado. **No cambia el progreso funcional de producto (sigue 0%)** porque no hay código implementado/verificado. Siguiente paso autorizado por propietario: avanzar a Carrera 02 (diseño/plan), sujeto a aceptación del plan antes de codificar.
- 2026-12-06: C02 bootstrap técnico (Fase 0/Fase 1 inicial) preparado en repo: monorepo TS, schema/migraciones SQLite+PG, repos DB mínimos, API health, tests node:test, scripts de migración/no-secrets/copy-migrations, workflow CI. Verificación local de ejecución no realizada por limitación del entorno (node/npm no confiables en Android/proot); pendiente CI GitHub Actions como evidencia real. Progreso funcional de producto: 0%.
