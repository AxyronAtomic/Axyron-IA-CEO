# Registro de decisiones (ADR index)

Las decisiones tecnológicas se registran con contexto, problema, opciones, criterios, decisión, consecuencias, riesgos, fecha y responsable. No seleccionar tecnologías por moda ni inventar infraestructura ya disponible.

## Decisiones ya fijadas por el propietario
- Nombre del proyecto: AXYRON AI CEO.
- Repositorio: `AxyronAtomic/Axyron-IA-CEO`.
- Rama de trabajo: `main`; no crear ramas sin permiso.
- Arquitectura: híbrida, núcleo cloud y workers distribuidos.
- Interfaz: panel web + chat privado.
- Runtime autónomo propio; no depender de Claude Code/OpenCode.
- Multiempresa con aislamiento.
- Estudio multimedia central compartido: voz/audio, imagen y vídeo; presupuesto y activos aislados por empresa.
- Vigilancia programada 24/7 persistente con alertas, evidencias y oportunidades.
- Chrome/browser intelligence y desktop computer-use local opcional con consentimiento.
- 25 carreras secuenciales.
- El propietario mantiene autoridad final; acciones críticas requieren aprobación.
- No backups no solicitados.
- **CI/CD / GitHub Actions: desbloqueado por mandato del propietario (2026-12-06).** Las pruebas, ejecuciones y trabajos de validación se hacen con GitHub Actions (workflows en `.github/workflows/`), documentados y sin secretos hardcodeados. Mantener principio de mínima exposición y aprobación para despliegues/costes.
- No modificar los repositorios AXYRON ATOMIC ni Cyber Core durante la construcción.

## Aceptación de Carrera 01 (registro)
- **2026-12-06 — Propietario acepta el diseño de Carrera 01.** Mensaje de aceptación: "asepto el diseño puedes abansar con la siguiente carrera" (transcrito literal). Efecto: C01 queda cerrada como fase de diseño/arquitectura documental aceptada. **No implica implementación ni progreso funcional de producto (0%).** Se autoriza avanzar a C02 en fase de diseño/plan; la codificación de C02 requiere aceptación explícita del plan de C02.

## Pendiente de decidir tras discovery
Cloud/hosting definitivo; proveedor/es de modelos; almacenamiento object-store productivo; autenticación productiva (IdP); canales de notificación; estrategia de despliegue; presupuestos y SLO medidos; observabilidad managed/self-hosted.

## Resoluciones propuestas (pendientes de aceptación propietario) — ADR-009
Para desbloquear C02/C03/C04 se propone un **stack MVP local-first, portable a cloud** (ver [ADR-009](adr/ADR-009-mvp-runtime-stack-proposal.md), estado **Propuesta para aceptación**):
- Lenguaje/runtime: TypeScript sobre Node.js (ya presente en entorno), monorepo con workspaces.
- API: HTTP+JSON (Fastify/Express-class, por confirmar en implementación) con contratos de `docs/architecture/CONTRACTS.md`; validación con esquema (Zod/JSON Schema).
- DB transaccional MVP: PostgreSQL (portable, transacciones, JSONB, base para pgvector) con interfaz de repositorio; alternativa local de arranque rápido: SQLite detrás de la misma abstracción (solo dev/local, con límites de concurrencia documentados).
- Vector/memoria semántica: diferida a C07; interfaz definida, backend pgvector cuando se active.
- Cola/event bus MVP: cola durable en DB (outbox/jobs table) + dispatcher en proceso, detrás de interfaz `Queue/Bus` portable a NATS/RabbitMQ/SQS (C03/C04).
- Contenedores: Docker/Compose como target de empaquetado, pero **no requisito duro para correr el MVP local** (docker no confirmado en entorno). Arranque local por `node` + DB local.
- Auth MVP: modo local single-operator (propietario) con token de sesión firmado + RBAC local; interfaz OIDC para sustitución futura (ADR futuro).
- Secretos: fichero local `.env` excluido de git / secret refs en DB; nunca en logs. Vault/KMS en despliegue cloud (futuro).
- Observabilidad: logs JSON estructurados + tabla de auditoría append-only + métricas básicas en proceso; OTel/exportador en C25.

**Importante:** son propuestas técnicas para MVP, reversibles. No se contratan servicios ni se seleccionan proveedores cloud/modelos pagados.

## ADRs
Los ADRs detallados están en [`docs/adr/`](adr/README.md):

- [ADR-001 — Arquitectura híbrida Control Plane / Execution Plane](adr/ADR-001-hybrid-control-execution-architecture.md) (Aceptada, mandato propietario)
- [ADR-002 — Aislamiento multi-tenant por diseño](adr/ADR-002-multi-tenant-isolation.md) (Aceptada, mandato propietario)
- [ADR-003 — Runtime propio; herramientas externas como adaptadores](adr/ADR-003-runtime-propio-vs-dependencia-externa.md) (Aceptada, mandato propietario)
- [ADR-004 — Estrategia de contratos API y eventos versionados](adr/ADR-004-contracts-and-events-strategy.md) (Propuesta)
- [ADR-005 — Política de aprobación humana y autoridad delegada](adr/ADR-005-human-approval-policy.md) (Aceptada, mandato propietario)
- [ADR-006 — Proveedores intercambiables mediante adaptadores](adr/ADR-006-provider-agnostic-adapters.md) (Aceptada, mandato propietario)
- [ADR-007 — Observabilidad, trazabilidad y auditoría append-only](adr/ADR-007-observability-and-audit.md) (Propuesta)
- [ADR-008 — Decisiones tecnológicas pendientes (stack/infra)](adr/ADR-008-technology-decisions-pending.md) (Parcialmente resuelto para MVP por propuesta ADR-009; pendiente aceptación)
- [ADR-009 — Stack MVP runtime local-first (C02/C03/C04)](adr/ADR-009-mvp-runtime-stack-proposal.md) (**Propuesta para aceptación**)

## Notas
- Las decisiones fijadas por propietario se documentan como ADRs aceptados por mandato; no se reinterpretan como decisiones técnicas nuevas.
- Las decisiones tecnológicas de MVP se proponen en ADR-009 con criterios y rollback; no son efectivas hasta aceptación del propietario.
- No se seleccionan proveedores cloud/modelos pagados en esta fase.
