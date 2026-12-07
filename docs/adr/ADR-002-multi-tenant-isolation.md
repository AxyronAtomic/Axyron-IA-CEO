# ADR-002 — Aislamiento multi-tenant por diseño

- **Estado:** Aceptada (mandato propietario)
- **Fecha:** 2026-12-06
- **Carrera:** 01
- **Decisores:** Propietario (mandato); Arquitectura Carrera 01

## Contexto
La plataforma gestiona múltiples empresas con datos, credenciales, presupuestos, clientes, activos, memoria y auditoría diferentes. Una fuga cross-tenant es incidente crítico.

## Decisión
Aplicar aislamiento multi-tenant en todas las capas:
- `tenant_id` obligatorio en entidades, eventos, jobs, logs, métricas, archivos, secretos y trazas.
- Autorización en backend (RBAC + políticas contextuales); nunca confiar en frontend/agente.
- Separación lógica fuerte por defecto; separación física por tenant solo cuando el riesgo/contrato lo exija (decisión futura por discovery).
- Workspaces, colas, buckets, perfiles browser, caches y artefactos multimedia particionados por tenant.
- Secretos y tokens por tenant en vault; prohibido reusar credenciales entre tenants.
- Pruebas negativas cross-tenant obligatorias en cada carrera que toque datos/acciones.

## Alternativas consideradas
1. **Instancia completa por empresa.**
   - Pros: aislamiento físico máximo.
   - Contras: coste/operación altos; dificulta estudio multimedia compartido; sobreingeniería para fase inicial.
2. **Base de datos compartida sin disciplina de tenant.**
   - Pros: rapidez inicial aparente.
   - Contras: riesgo alto de fuga; inaceptable.
3. **Multi-tenant lógico con controles fuertes + particionado físico selectivo (elegida).**
   - Pros: balance entre seguridad, coste y operación; permite escalar; compatible con mandato.
   - Contras: exige disciplina rigurosa de diseño, pruebas y observabilidad.

## Consecuencias
- Todo contrato/API/evento incluye `tenant_id` y `correlation_id`.
- El modelo de dominio define invariantes de tenant (ver `docs/architecture/DOMAIN_MODEL.md`).
- Auditoría y métricas deben poder filtrarse por tenant sin exponer otros tenants.
- El "estudio multimedia compartido" comparte infraestructura, no datos ni permisos.

## Riesgos
- Fuga por consulta sin filtro tenant. Mitigación: repositorios con scoping obligatorio, tests negativos, revisiones.
- Fuga por cache/archivo compartido. Mitigación: namespaces por tenant, claves compuestas, políticas de storage.
- Fuga por logs. Mitigación: redacción de secretos/PII y campos tenant explícitos.

## Seguimiento
- Carrera 11 debe demostrar pruebas negativas cross-tenant.
- Carrera 25 debe incluir pentest/revisión de aislamiento.
