# ADRs — AXYRON AI CEO

Registro de decisiones arquitectónicas de la Carrera 01. Formato basado en ADR (MADR-lite): estado, contexto, decisión, alternativas, consecuencias, riesgos y seguimiento.

## Índice

| ID | Título | Estado | Fecha |
|---|---|---|---|
| [ADR-001](ADR-001-hybrid-control-execution-architecture.md) | Arquitectura híbrida Control Plane / Execution Plane | Aceptada (mandato propietario) | 2026-12-06 |
| [ADR-002](ADR-002-multi-tenant-isolation.md) | Aislamiento multi-tenant por diseño | Aceptada (mandato propietario) | 2026-12-06 |
| [ADR-003](ADR-003-runtime-propio-vs-dependencia-externa.md) | Runtime propio; herramientas externas como adaptadores | Aceptada (mandato propietario) | 2026-12-06 |
| [ADR-004](ADR-004-contracts-and-events-strategy.md) | Estrategia de contratos API y eventos versionados | Propuesta (Carrera 01) | 2026-12-06 |
| [ADR-005](ADR-005-human-approval-policy.md) | Política de aprobación humana y autoridad delegada | Aceptada (mandato propietario) | 2026-12-06 |
| [ADR-006](ADR-006-provider-agnostic-adapters.md) | Proveedores intercambiables mediante adaptadores | Aceptada (mandato propietario) | 2026-12-06 |
| [ADR-007](ADR-007-observability-and-audit.md) | Observabilidad, trazabilidad y auditoría append-only | Propuesta (Carrera 01) | 2026-12-06 |
| [ADR-008](ADR-008-technology-decisions-pending.md) | Decisiones tecnológicas pendientes (stack/infra) | Parcialmente resuelto para MVP por propuesta ADR-009; pendiente aceptación | 2026-12-06 (act. 2026-12-06) |
| [ADR-009](ADR-009-mvp-runtime-stack-proposal.md) | Stack MVP runtime local-first (C02/C03/C04) | **Propuesta para aceptación** | 2026-12-06 |
| [ADR-010](ADR-010-outbox-worker-and-approvals-runtime.md) | Outbox transaccional, worker in-process y runtime de aprobaciones | Implementada (Fase 1b); pendiente validación end-to-end | 2026-12-08 |

## Convenciones
- Estados: `Propuesta`, `Aceptada`, `Rechazada`, `Sustituida`, `PENDIENTE`.
- Las decisiones fijadas por el propietario se marcan como "Aceptada (mandato propietario)" y no se reabren sin autorización explícita.
- Ningún ADR selecciona proveedor/tecnología concreta sin evidencia de discovery, coste y entorno.
- Los ADRs se actualizan por nueva decisión que los sustituya; no se reescribe historial.
