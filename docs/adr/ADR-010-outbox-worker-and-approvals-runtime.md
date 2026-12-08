# ADR-010 — Outbox transaccional, worker in-process y runtime de aprobaciones

- **Estado:** Implementada (Fase 1b de C02); pendiente integración end-to-end y cierre de criterios de aceptación
- **Fecha:** 2026-12-08
- **Carrera:** 02 (AI CEO Core)
- **Decisores:** Arquitectura + implementación C02
- **Relacionado:** ADR-004 (contratos y eventos), ADR-005 (aprobación humana), ADR-006 (adaptadores), ADR-007 (observabilidad), ADR-009 (stack MVP)

## Contexto

C02 necesita ejecutar trabajo asíncrono (dispatch de tareas, evaluación de goals, expiración de aprobaciones) sin perder eventos cuando una transacción de dominio falla, y sin acoplar el núcleo a un broker externo antes de C03/C04. También necesita que una aprobación humana autorice exactamente el payload revisado (no otro distinto) y que ninguna operación cruce tenants.

El stack MVP (ADR-009) propone PostgreSQL como DB principal (SQLite solo dev) y outbox/jobs en DB con dispatcher in-process. En Fase 1b se implementaron los módulos base en `packages/domain`, `packages/queue`, `packages/security`, `packages/application` y `packages/db`.

## Decisión

1. **Outbox transaccional como fuente de eventos.** El cambio de estado de dominio y el evento se persisten en la misma transacción (`outbox_events`). La publicación es posterior; los consumidores son idempotentes por `event_id`.
2. **Worker in-process con lease/retry/backoff/dead-letter.** `packages/queue` define los puertos `OutboxStore`, `JobHandler`, `Queue` y `Worker`, e implementa `OutboxDispatcher` y `WorkerRuntime`:
   - claim por lote (`claimPending`) con `workerId`, `leaseMs` y `limit`;
   - routing por `event_type` a handlers registrados (handler duplicado rechazado);
   - idempotencia por `eventId` (`isEventProcessed` → `markDone`);
   - reintento con backoff exponencial y techo (`baseBackoffMs`, `maxBackoffMs`);
   - dead-letter cuando `attempts >= maxAttempts`;
   - heartbeat periódico para renovar lease y parada graceful.
3. **Aprobaciones con binding de payload y tenant scope.** `packages/security` implementa `createApprovalRequest`, `approveApprovalRequest`, `rejectApprovalRequest` y `expireApprovalRequest` sobre el puerto `ApprovalStore`: hash canónico `sha256` del payload, comprobación de tenant, estado pendiente, expiración y coincidencia de hash. La decisión y el cambio de estado se persisten de forma atómica cuando el store lo soporta.
4. **Policy engine determinista.** `evaluatePolicy`/`evaluate` niega autenticación ausente y acceso cross-tenant, exige aprobación para acciones de alto impacto (`HIGH_IMPACT_CATEGORIES` + reglas) y aplica un default seguro `require_approval`; `detectHighImpact` expone reglas y categorías coincidentes.
5. **Persistencia en DB para worker y aprobaciones.** La migración `003_outbox_worker` (PG y SQLite) y los repos `outbox-worker.ts`/`approvals.ts` adaptan el esquema a los puertos, con tenant scoping en cada consulta.

## Alternativas consideradas

- **Broker externo desde el inicio (NATS/RabbitMQ/Redis Streams):** aplazado a C03/C04. Los puertos permiten sustituir el dispatcher sin tocar el dominio.
- **Dispatcher sin lease:** rechazado. Con varios workers se duplicaría trabajo y no habría recuperación ante caída del worker.
- **Aprobación sin payload-hash:** rechazado. Permitiría aprobar un resumen y ejecutar un payload distinto.
- **Policy basada en LLM:** rechazado para MVP. No es determinista ni auditable.
- **Claim con `SELECT ... FOR UPDATE SKIP LOCKED` en PostgreSQL:** no adoptado todavía; ver limitaciones.

## Consecuencias

### Positivas
- Consistencia estado+evento en una transacción: no se pierden eventos por un fallo entre escrituras.
- Núcleo desacoplado de broker; migración futura mediante el puerto `OutboxStore`.
- Aprobaciones verificables contra el payload revisado (binding criptográfico).
- Policy engine testeable y explicable (regla + razón + decisión).

### Negativas / tradeoffs
- Entrega **at-least-once**: los handlers deben ser idempotentes.
- Polling en DB añade latencia y carga; throughput limitado frente a un broker dedicado.
- Worker in-process: una sola instancia en MVP, sin scheduler distribuido.
- El estado `processing` se representa como `pending` + lease, porque el CHECK legado de `outbox_events.status` no incluye `processing`.

## Riesgos y limitaciones

- **At-least-once:** un handler puede ejecutarse dos veces si `markDone` falla después del efecto del handler. Mitigación: idempotencia del handler y por `eventId`.
- **Claim sin SKIP LOCKED:** `claimPendingOutboxEvents` hace select de candidatos + update condicional dentro de una transacción. Es seguro en SQLite single-process y aceptable para el MVP en PG, pero bajo alta concurrencia hay contención; reemplazar por CTE con `FOR UPDATE SKIP LOCKED`.
- **Heartbeat best-effort:** el contador de ids renovados es optimista (el `DbClient` no expone `rowCount`) y el heartbeat del worker ignora errores.
- **Dead-letter sin operación:** no hay alerting ni herramienta de reproceso todavía.
- **Integración end-to-end pendiente:** `WorkerRuntime` y los endpoints de approvals/policy aún no están cableados en `apps/control-plane-api`; los tests E2E de Fase 5 están pendientes.
- **Estado CI no declarado:** esta ADR no afirma builds ni tests verdes; C02 sigue en curso.

## Seguimiento

- Cablear el worker y los endpoints de approvals/policy en la API.
- Tests E2E: goal→plan→task→evidence→evaluate→complete; require_approval→approve/reject; retry→dead_letter→replan; negativos cross-tenant.
- Evaluar `SKIP LOCKED` para PostgreSQL cuando exista concurrencia real.
- ADR-009 listaba un futuro "ADR-010" para selección de DB productiva; ese tema sigue pendiente y se numerará cuando se aborde.

## Historial

- 2026-12-08: ADR creada al documentar la Fase 1b implementada (módulos).
