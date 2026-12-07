# ADR-009 — Stack MVP runtime local-first (C02/C03/C04)

- **Estado:** Propuesta para aceptación (NO implementada; no contratar servicios)
- **Fecha:** 2026-12-06
- **Carrera:** 02 (desbloquea C03/C04)
- **Decisores:** Propietario (aceptación requerida) + Arquitectura
- **Supersede parcialmente:** ADR-008 (solo áreas MVP listadas; el resto sigue PENDIENTE)

## Contexto

C01 (diseño) fue aceptada por el propietario (2026-12-06). C02 necesita un stack técnico mínimo para implementar el AI CEO Core sin violar los mandatos: runtime propio, híbrido (control/execution), multi-tenant por diseño, proveedores intercambiables, bajo coste, portable local→cloud, sin seleccionar proveedores cloud/modelos pagados.

**Evidencia de entorno (2026-12-06):** `node`, `npm`, `python3`, `go`, `git`, `gh` disponibles en `/usr/bin`. `docker` **no confirmado**. No hay infraestructura cloud contratada ni credenciales/proveedores configurados en el repo.

Restricciones: no repos externos; no secrets; no deps pagadas; monorepo simple. CI/CD: **desbloqueado por mandato del propietario** (2026-12-06) — las pruebas, ejecuciones y trabajos de validación se documentan/ejecutan con GitHub Actions cuando corresponda; mantener workflows mínimos, auditables y sin secretos hardcodeados.

## Decisión (propuesta)

Adoptar un **stack MVP local-first, portable a cloud**, con contratos internos estables y adaptadores en los bordes.

### 1) Lenguaje y runtime
- **Propuesta:** TypeScript (strict) sobre Node.js LTS (runtime ya presente).
- **Gestor de paquetes:** `npm` workspaces (presente; sin introducir pnpm/yarn sin necesidad).
- **Build:** `tsc` (o `tsx` solo dev) — decisión de tooling menor al implementar.
- **Alternativas:** Go (binario único, buen rendimiento) / Python (rápido para prototipos) / Rust.
- **Por qué TS/Node:** presente en entorno; excelente para APIs/eventos/IO; tipado estático; ecosistema de validación (zod/json-schema), HTTP, testing; facilita compartir tipos de contratos entre control-plane, worker-sdk y web (C22). Go queda como opción natural para workers de alto rendimiento futuros (protocolo de worker es language-agnostic por HTTP/JSON). Python reservado para ML/media workers futuros.
- **Tradeoff:** Node single-threaded para CPU-bound (mitigado: workers externos para ejecución pesada, acorde a ADR-001). Menor rendimiento bruto que Go/Rust (aceptable para MVP de control plane).

### 2) Estructura de monorepo
- **Propuesta:** monorepo npm workspaces:
  - `apps/` (control-plane-api, worker-runtime [C03/C04], web [C22])
  - `packages/` (domain, contracts, policy, db, queue, observability, sdk-worker, config)
  - `infra/` (docker-compose, migrations, scripts locales) — sin aplicar cloud real
  - `docs/` (ya existe)
- **Por qué:** límites claros, dependencias internas explícitas, extraíble a repos separados si escala (ADR-001 permite evolución).

### 3) Base de datos transaccional
- **Propuesta:** PostgreSQL como DB principal (transaccional, JSONB, extensiones, pgvector path, RLS posible). Interfaz `Repository`/`UnitOfWork` en `packages/db` para no acoplar dominio a SQL.
- **Modo local de arranque:** dos perfiles:
  - `local-pg`: PostgreSQL local (docker-compose **opcional** o instalación local). **Preferido** para paridad con prod.
  - `local-sqlite`: SQLite (archivo) detrás del mismo contrato de repositorio, **solo dev/bootstrap** cuando no haya PG disponible. Limitaciones: concurrencia de escritura, sin RLS/pgvector nativo, comportamiento de JSON/locking distinto.
- **Regla:** CI/tests de integración de C02 deben correr contra PostgreSQL (real) antes de declarar "done"; SQLite es conveniencia local, no target de producción.
- **Por qué no SQLite-only:** colas/jobs concurrentes, outbox, multi-worker y futura multi-instancia requieren concurrencia transaccional real.
- **Tradeoff:** PG requiere servicio local. Mitigación: docker-compose opcional + documentación de instalación nativa; SQLite permite primer arranque.

### 4) Vector store / memoria semántica
- **Propuesta:** **diferido a C07**. Definir interfaz `MemoryIndex` en contratos; implementación MVP `none`/`pgvector` cuando PG esté activo.
- **Por qué:** C02 no necesita búsqueda semántica para el ciclo de objetivos/planes/tareas; evita dependencia extra.

### 5) Cola / bus de eventos
- **Propuesta:** **DB outbox + jobs table** (transaccional) + dispatcher in-process (polling con lease) como MVP. Interfaz `EventBus`/`JobQueue` en `packages/queue`.
- **Evolución:** C03/C04 puede sustituir dispatcher por NATS JetStream / RabbitMQ / Redis Streams manteniendo interfaz.
- **Por qué:** outbox garantiza consistencia "estado de dominio + evento" en una transacción (crítico para auditabilidad). Sin infra extra; funciona local y en cloud con la misma DB.
- **Tradeoff:** polling tiene latencia mayor que push (aceptable MVP; configurable). Throughput limitado vs Kafka (no requerido por MVP).

### 6) API
- **Propuesta:** HTTP+JSON REST interno (`/v1`) alineado a `docs/architecture/CONTRACTS.md`. Framework HTTP ligero (Fastify recomendado por validación/schema/perf; Express aceptable) — elección final al implementar, ambos cumplen interfaz.
- **Validación:** JSON Schema / Zod en borde; tipos compartidos desde `packages/contracts`.
- **AuthN/AuthZ:** middleware server-side; nunca en cliente.

### 7) Auth (MVP)
- **Propuesta:** modo `local-owner` (single operator, propietario) con credenciales locales hasheadas + sesión firmada (JWT/PASETO) y RBAC mínimo (owner/admin). Modelo de datos incluye `users`, `memberships`, `roles` desde el inicio para no romper multi-tenant.
- **Interfaz:** `IdentityProvider`/`AuthVerifier` para sustituir por OIDC/IdP en futuro (Keycloak/Auth0/Cognito/self-hosted) sin tocar dominio.
- **Por qué:** no hay IdP contratado; C02 necesita proteger la API localmente.
- **Riesgo:** no apto para multiusuario productivo sin hardening (C25).

### 8) Secretos
- **Propuesta:** `.env.local` (gitignored) para dev; referencias `secret_ref` en DB; resolución por `SecretProvider` (`env` local, `vault/kms` futuro).
- **Prohibido:** secretos en código, logs, eventos, prompts.

### 9) Contenedores / despliegue
- **Propuesta:** Dockerfile + `docker-compose.yml` en `infra/` como **target de empaquetado** (PG + api + worker). No obligatorio para correr MVP local (docker no confirmado). C03 formaliza.
- **Arranque local mínimo:** `npm install && npm run migrate && npm run dev` con PG/SQLite local.

### 10) Observabilidad
- **Propuesta:** logs JSON estructurados (nivel, timestamp, tenant_id, correlation_id, service, action, outcome); `audit_events` append-only en DB; endpoint `/health`; métricas básicas en memoria/log.
- **Evolución:** OTel + Prometheus/Grafana/Loki en C25.

### 11) Almacenamiento de artefactos/evidencias
- **Propuesta MVP:** filesystem local bajo `./data/artifacts/{tenant_id}/` con referencia en DB + hash; interfaz `ArtifactStore` para S3/GCS/MinIO futuro.
- **Riesgo:** local no escala multi-nodo; aceptable MVP single-node.

### 12) Model providers / media / cloud
- **Sigue PENDIENTE** (ADR-008). C02 define la interfaz `ModelGateway` y `ProviderAdapter` pero no integra proveedores pagados.

## Alternativas consideradas

### A. Monolito TS + SQLite + sin colas (mínimo absoluto)
- Pros: arranque instantáneo, cero infra.
- Contras: no prueba concurrencia real; outbox débil; difícil escalar a workers; rompe paridad con prod. **Rechazada como target principal** (aceptada solo como perfil dev).

### B. Go control plane + NATS + PostgreSQL
- Pros: rendimiento, binario único, NATS excelente para jobs.
- Contras: más fricción para compartir contratos con web TS futura; NATS añade infra no confirmada; Go no era el runtime más obvio para iterar rápido en dominio complejo. **Rechazada para C02 MVP**; reconsiderar para workers/servicios hot-path.

### C. Python/FastAPI + Celery/Redis + PostgreSQL
- Pros: rápido de prototipar, bueno para IA.
- Contras: dos runtimes extra (Redis, worker celery), tipado más laxo en contratos, Celery añade complejidad operativa. **Rechazada para core**; Python viable para workers ML futuros.

### D. TS/Node + PostgreSQL + DB outbox/jobs + interfaces de puerto (elegida)
- Pros: usa entorno disponible; una sola DB para estado+outbox; transaccional; portable; fácil de testear local; evolutivo a broker real.
- Contras: dispatcher DB polling menos eficiente que broker dedicado; requiere disciplina de interfaces.

## Consecuencias

### Positivas
- C02 puede arrancar localmente con Node + PG/SQLite sin cloud.
- El outbox hace trazables los eventos de dominio desde el primer día.
- Las interfaces (`JobQueue`, `EventBus`, `ArtifactStore`, `SecretProvider`, `IdentityProvider`, `ModelGateway`) evitan lock-in.
- Multi-tenant y RBAC modelados desde el esquema inicial (no parche posterior).

### Negativas / tradeoffs
- Requiere PostgreSQL para tests de integración serios.
- El dispatcher en DB es un componente a reemplazar en C03/C04.
- TS no es ideal para workloads CPU intensivos (se delega a workers).

## Riesgos y mitigaciones
- **Riesgo:** SQLite diverge de PG. **Mitigación:** tests CI de C02 contra PG; SQLite marcado "dev only".
- **Riesgo:** dispatcher DB se vuelve cuello de botella. **Mitigación:** interfaz `JobQueue` + métricas de lag; migrar a broker en C03.
- **Riesgo:** modelo de auth local se usa en prod por accidente. **Mitigación:** flag de entorno `AUTH_MODE=local-owner` explícito, warning en logs, checklist C25.
- **Riesgo:** sobre-diseño de interfaces. **Mitigación:** interfaces mínimas (1-2 métodos reales por puerto) extraídas cuando haya segundo uso.

## Criterios de aceptación de esta decisión
- [ ] Propietario acepta explícitamente ADR-009.
- [ ] Se confirma si PostgreSQL local estará disponible (docker o nativo) para C02.
- [ ] Se confirma el perfil de arranque preferido (`local-pg` o `local-sqlite` dev only).

## Seguimiento / ADRs futuros
- ADR-010: selección DB productiva (cuando haya entorno cloud/presupuesto).
- ADR-011: broker/colas productivo (C03).
- ADR-012: auth/IdP productivo (C22/C25).
- ADR-013: object storage productivo.
- ADR-014: model gateway / proveedores.
- ADR-015: observabilidad productiva.

## Historial
- 2026-12-06: propuesta inicial creada a partir de evidencia de entorno real y mandatos de C01.
