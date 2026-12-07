# ADR-004 — Estrategia de contratos API y eventos versionados

- **Estado:** Propuesta (Carrera 01)
- **Fecha:** 2026-12-06
- **Carrera:** 01
- **Decisores:** Arquitectura Carrera 01 (propuesta; requiere aceptación en implementación)

## Contexto
Múltiples servicios y workers deben comunicarse sin acoplamiento directo a proveedor ni a base de datos compartida. Se requiere trazabilidad, idempotencia y evolución segura.

## Decisión
- **APIs síncronas:** REST/JSON versionadas (`/v1/...`) para comandos/consultas del Control Plane y frontends. Contratos documentados en formato OpenAPI-style resumido (Carrera 01) y OpenAPI completo cuando exista servicio (Carrera 02+).
- **Eventos asíncronos:** envelope común versionado `event.v1` sobre bus durable (tecnología PENDIENTE). Eventos para hechos de dominio; comandos no se disfrazan de eventos.
- **Idempotencia:** `idempotency_key` en comandos mutantes; `event_id` único en eventos; consumidores idempotentes.
- **Versionado:** cambios compatibles añaden campos opcionales; cambios incompatibles crean `v2` o nuevo `event_type` versionado.
- **Schema ownership:** cada servicio dueño publica su contrato; otros consumen por contrato, no por tabla interna.
- **Entrega:** at-least-once asumida para eventos; dedupe por `event_id`/`idempotency_key`.

## Alternativas consideradas
1. **Solo REST síncrono.**
   - Pros: simple.
   - Contras: malo para tareas largas, fan-out, monitorización y resiliencia.
2. **Solo eventos.**
   - Pros: desacople máximo.
   - Contras: complejidad innecesaria para CRUD/consultas simples.
3. **Híbrido comandos API + eventos de dominio (elegida).**
   - Pros: encaja con flujos largos y UI en tiempo real; separa intención de hecho.
   - Contras: requiere disciplina de esquema y compatibilidad.

## Consecuencias
- Se define envelope canónico en `docs/architecture/CONTRACTS.md`.
- Los workers consumen jobs por cola y emiten eventos/heartbeats; no escriben en DB ajena.
- Panel/chat consumen API y stream de eventos/notificaciones (mecanismo PENDIENTE).

## Riesgos
- Duplicados por at-least-once. Mitigación: idempotencia obligatoria.
- Evolución de esquemas rota consumidores. Mitigación: compatibilidad hacia atrás y versionado.
- Eventos con datos sensibles. Mitigación: minimización, referencias a IDs, no secretos en payload.

## Seguimiento
- Implementar validación de esquemas en Carrera 02/03.
- Registrar catálogo de eventos por servicio en Carrera 02+.
