# Carrera 03 — Infraestructura híbrida (control plane desplegable)

Estado: diseño MVP aprobado por el coordinador (2026-12-12). Implementación incremental con validación en CI.
Depende de: C02 (API, worker OODA, outbox durable, PostgreSQL).
No incluye: Kubernetes/Terraform de producción ni secretos reales (ver ADR pendiente en fase 3c).

## 1. Objetivo

Desplegar el control plane de forma reproducible y ejecutable fuera del checkout de desarrollo:

- API y worker OODA como procesos separados del mismo artefacto.
- PostgreSQL como base principal.
- Cola durable = `outbox_events` transaccional (ya implementada en C02); no se introduce un broker externo en el MVP.
- Registro de workers y heartbeat con detección de workers caídos.

## 2. Decisiones MVP (local-first)

| Decisión | Motivo |
|---|---|
| Imagen Docker multi-stage (`node:22-bookworm-slim`) | Reproducible, sin toolchain de build en runtime. |
| Docker Compose con `postgres`, `api`, `worker` | Entorno híbrido local en una sola orden; fácil de supervisar. |
| API y worker separados | Aísla el bucle OODA del servidor HTTP y permite escalar/reiniciar sin cortar la API. |
| Outbox DB como cola durable | Ya es transaccional con el estado de dominio (C02, O-01/O-02); evita dependencia operativa extra. |
| Registro de workers en DB (`worker_registry`) | Heartbeat y reaper de leases sin infraestructura adicional. |
| Healthchecks HTTP y `pg_isready` | `depends_on: condition: service_healthy` fiable en Compose. |
| Logs JSON a stdout | Compatible con cualquier colector sin acoplarse a uno. |

## 3. Fases

### 3a. Artefactos de despliegue (esta entrega)
- `Dockerfile` multi-stage (deps → build → runtime no-root).
- `.dockerignore`.
- `docker-compose.yml`: `postgres` (volumen + healthcheck), `api` (puerto 8080, healthcheck), `worker` (mismo artefacto, comando `worker-main.js`).
- `.env.docker.example` con variables (sin secretos reales).
- CI: job que construye la imagen Docker en GitHub Actions.

### 3b. Registro de workers y heartbeat
- Migración `004_worker_registry`: `id`, `tenant_id`, `worker_id`, `status` (`starting|healthy|draining|stopped`), `last_heartbeat_at`, `capabilities_json`, `metadata_json`.
- Repos tenant-scoped + endpoint/uso interno: el worker registra heartbeat en cada ciclo; reaper marca `stale` cuando `last_heartbeat_at < now - lease`.
- Tests: heartbeat renueva, worker caído se detecta, aislamiento por tenant.

### 3c. Operación
- Runbook de backup/restore PostgreSQL y rotación de secretos.
- ADRs de despliegue: Compose MVP → Kubernetes/Terraform solo si se justifica (C25 producción).

## 4. Criterios de aceptación (C03)

1. `docker build` de la imagen pasa en CI.
2. `docker compose config` válido y servicios con healthcheck/dependencias correctas.
3. API responde `/health` y worker OODA arranca contra PostgreSQL del compose.
4. Worker registry con heartbeat y reaper de workers caídos (fase 3b).
5. Documentado cómo desplegar, parar y recuperar el stack sin secretos en el repo.

## 5. Riesgos y limitaciones

- Compose no es producción: sin réplicas, sin rolling deploy, sin gestor de secretos.
- La concurrencia de `claimPending` en PostgreSQL es MVP (sin `SKIP LOCKED`, ver ADR-010).
- El presupuesto monetario (G-05 de C02) queda pendiente de modelo de costes.
- La validación real de la imagen se hace en GitHub Actions; el entorno Android/proot local no es target.
