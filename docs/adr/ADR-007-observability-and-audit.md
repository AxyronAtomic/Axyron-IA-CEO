# ADR-007 — Observabilidad, trazabilidad y auditoría append-only

- **Estado:** Propuesta (Carrera 01)
- **Fecha:** 2026-12-06
- **Carrera:** 01
- **Decisores:** Arquitectura Carrera 01

## Contexto
El sistema ejecuta acciones autónomas, maneja múltiples empresas y debe demostrar qué ocurrió, por qué, con qué permisos y con qué resultado. Sin trazabilidad no hay confianza ni depuración.

## Decisión
- **Logs estructurados** con `tenant_id`, `service`, `actor_id`, `action`, `correlation_id`, `causation_id`, `severity`, `outcome`.
- **Métricas** por servicio/worker/cola/proveedor (latencia, errores, colas, coste, rate limits, heartbeats).
- **Trazas distribuidas** para flujos que cruzan Control Plane y workers.
- **Auditoría append-only** para acciones de negocio/seguridad: actor, tenant, acción, objetivo, autorización, timestamp, resultado, evidencia.
- **Evidencias** (artefactos, diffs, capturas, IDs externos, hashes) vinculadas a tareas/decisiones.
- **Redacción** de secretos/PII sensible en logs; secretos nunca en texto plano.

## Alternativas consideradas
1. **Logs planos por archivo.**
   - Pros: simple.
   - Contras: insuficiente para correlación y multi-tenant.
2. **Solo monitoreo de infraestructura.**
   - Pros: fácil.
   - Contras: no explica decisiones de negocio ni acciones de agentes.
3. **Observabilidad + auditoría de negocio append-only (elegida).**
   - Pros: trazabilidad end-to-end y soporte de incidentes/compliance.
   - Contras: coste de almacenamiento y diseño.

## Consecuencias
- `Audit Service` es componente de Control Plane.
- Los eventos y APIs transportan IDs de correlación.
- Las decisiones del AI CEO guardan referencia a evidencia.

## Riesgos
- Log de datos sensibles. Mitigación: clasificación y redacción.
- Auditoría manipulable. Mitigación: append-only, permisos separados, exportación controlada (detalle técnico PENDIENTE).
- Coste de observabilidad. Mitigación: muestreo/retención por definir en ADR-008/Carrera 25.

## Seguimiento
- Carrera 03: métricas/heartbeats/logs.
- Carrera 25: hardening, retención, respuesta a incidentes.
