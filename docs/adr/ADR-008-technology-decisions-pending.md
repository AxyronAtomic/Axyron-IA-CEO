# ADR-008 — Decisiones tecnológicas pendientes (stack/infra)

- **Estado:** Parcialmente resuelto para MVP por propuesta [ADR-009](ADR-009-mvp-runtime-stack-proposal.md) (**pendiente aceptación propietario**). Decisiones cloud/managed/proveedores siguen PENDIENTES.
- **Fecha original:** 2026-12-06
- **Actualización:** 2026-12-06 (propuesta MVP C02/C03/C04; ver Historial)
- **Carrera:** 01 (original) / 02 (actualización)
- **Decisores:** Propietario + Arquitectura (pendiente de aceptación)

## Contexto
El repositorio está en fase fundacional. No hay evidencia en el repo de stack, cloud, presupuesto, cargas reales, proveedores contratados ni SLOs de producción. El mandato prohíbe inventar infraestructura o seleccionar tecnologías sin evidencia.

## Decisión original (2026-12-06)
No fijar tecnologías concretas en Carrera 01. Registrar opciones y criterios de selección. La selección se haría mediante ADRs específicos tras discovery.

## Actualización propuesta (2026-12-06) — MVP local-first
Para desbloquear C02/C03/C04 sin contratar cloud ni proveedores pagados, se propone en **[ADR-009](ADR-009-mvp-runtime-stack-proposal.md)** un stack MVP local-first y portable:

| Área | Estado | Propuesta MVP (ADR-009) | Sigue pendiente (post-MVP / prod) |
|---|---|---|---|
| Lenguaje backend / runtime | **Propuesta MVP** | TypeScript (strict) + Node.js (presente en entorno), npm workspaces | Evaluar Go para workers hot-path cuando haya métrica |
| Frontend web | PENDIENTE | N/A en C02 (C22) | Selección framework (React/Next/Vue/etc.) en C22 |
| DB transaccional | **Propuesta MVP** | PostgreSQL principal; SQLite solo dev/local detrás de interfaz repositorio | DB managed/cloud, HA, backups, RLS productiva |
| Vector store / búsqueda semántica | Diferido | Interfaz `MemoryIndex`; sin backend en C02 | pgvector/Qdrant/managed (C07) |
| Event bus / colas durables | **Propuesta MVP** | DB outbox + jobs table + dispatcher in-process (interfaz `JobQueue/EventBus`) | NATS/RabbitMQ/Redis Streams/SQS (C03/C04) |
| Object storage | **Propuesta MVP** | Filesystem local `./data/artifacts/{tenant_id}/` + interfaz `ArtifactStore` | S3/GCS/MinIO/Blob (cuando haya despliegue) |
| Contenedores/runtime workers | **Propuesta MVP** | Dockerfile+compose como target empaquetado; **no obligatorio** para correr local (docker no confirmado) | Orquestador (K8s/Nomad/systemd) según despliegue |
| Identidad/Auth | **Propuesta MVP** | `local-owner` (sesión firmada + RBAC local) con interfaz `IdentityProvider` | OIDC/IdP (Keycloak/Auth0/Cognito) en C22/C25 |
| Secret vault | **Propuesta MVP** | `.env.local` gitignored + `secret_ref` + interfaz `SecretProvider` | Vault/KMS/Secrets Manager |
| Model gateway / LLM providers | PENDIENTE | Interfaz `ModelGateway` definida; sin proveedor pagado | Selección proveedores (ADR-014) |
| Media providers | PENDIENTE | Solo interfaz adaptador | Selección proveedores (C19-21) |
| Observabilidad | **Propuesta MVP** | Logs JSON estructurados + `audit_events` append-only + `/health` | OTel + Prometheus/Grafana/Loki/Tempo |
| CI/CD | **Desbloqueado por mandato** | GitHub Actions para pruebas, ejecuciones y trabajos de validación (workflows en `.github/workflows/`); se activarán/documentarán según autorización del propietario | GitHub Actions (principal) u otro runner con autorización propietario |

## Criterios usados para la propuesta MVP
- Evidencia real de entorno: node/npm/python3/go/git/gh disponibles; docker no confirmado.
- Portabilidad local→cloud sin reescritura de dominio.
- Coste cero en licencias/servicios para arrancar.
- Aislamiento multi-tenant y auditabilidad desde el día 1 (ADR-002, ADR-007).
- Reversibilidad: cada elección detrás de interfaz/puerto.

## Consecuencias
- C02 puede diseñarse e implementarse (tras aceptación) contra interfaces estables.
- Las áreas marcadas PENDIENTE no bloquean C02 pero sí C07/C19-22/C25/producción.
- No se crean manifiestos de cloud real ni se contratan servicios.

## Riesgos
- Aceptar stack MVP sin confirmar disponibilidad de PostgreSQL local puede frenar tests de integración. Mitigación: confirmar perfil `local-pg` o `local-sqlite` (dev only).
- Deriva entre SQLite dev y PG. Mitigación: PG como target de CI/tests.

## Seguimiento
- Aceptación/rechazo de ADR-009 por propietario.
- Abrir ADR-010+ por cada área pendiente cuando haya evidencia.

## Historial
- 2026-12-06: decisión original — no fijar tecnologías en C01.
- 2026-12-06: actualización — propuesta MVP parcial en ADR-009 para desbloquear C02/C03/C04; mantiene decisiones cloud/proveedores como PENDIENTES. No se reescribe la decisión original, se complementa.
