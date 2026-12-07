# Plan de evolución por fases (alineado a 25 carreras)

Estado: roadmap técnico de arquitectura. No implica implementación ni fechas.

## Fase 0 — Fundamento documental (Carrera 01) — ACTUAL
**Objetivo:** diseño de referencia verificable.
- Entregables: C4, componentes/flujos, catálogo de servicios, contratos iniciales, modelo de dominio, ADRs, threat model.
- Salida: base para implementar sin acoplar proveedor.
- Dependencia: ninguna.

## Fase 1 — Núcleo de control (Carreras 02, 07 parcial, 08 parcial)
**Objetivo:** convertir el diseño en control plane mínimo.
- Carrera 02: Goal/Plan/Decision/Policy evaluation/Approval requests (API interna).
- Carrera 07: modelo de memoria con procedencia y tenant scoping (diseño+MVP).
- Carrera 08: tareas, DAG, estados, retries y watchdog lógico.
- Criterio de fase: un objetivo puede crear plan y tareas trazables con políticas.

## Fase 2 — Infraestructura y runtime ejecutable (Carreras 03, 04, 05, 06)
**Objetivo:** ejecución real aislada.
- Carrera 03: despliegue control plane, colas durables, registro de workers, heartbeat.
- Carrera 04: runtime sandbox (terminal/procesos/fs/contenedores) con límites.
- Carrera 05: Git/GitHub adapter y workspaces aislados.
- Carrera 06: registry de tools/MCP/skills con validación y permisos.
- Criterio: worker autorizado ejecuta tarea en sandbox y reporta evidencia.

## Fase 3 — Gobierno multiempresa y dominio de negocio (Carreras 11, 12, 13, 14)
**Objetivo:** operar empresas reales con aislamiento.
- Carrera 11: tenants, RBAC, presupuestos, onboarding/offboarding.
- Carrera 12: eventos financieros, presupuestos, reportes trazables.
- Carrera 13: CRM/marketing/ventas con consentimiento y aprobación.
- Carrera 14: business cases y oportunidades con separación hecho/supuesto.
- Criterio: dos tenants operan sin fuga de datos y con presupuestos independientes.

## Fase 4 — Inteligencia externa y operación digital (Carreras 15, 16, 17, 18)
**Objetivo:** observar y actuar en superficies externas autorizadas.
- Carrera 15: browser worker seguro.
- Carrera 16: desktop agent opcional consentido.
- Carrera 17: social intelligence por APIs autorizadas.
- Carrera 18: monitorización 24/7, dedupe, alertas con evidencia.
- Criterio: monitor programado detecta incidente, deduplica y notifica con evidencia.

## Fase 5 — Estudio multimedia (Carreras 19, 20, 21)
**Objetivo:** pipeline multimedia central con aislamiento y control de derechos/coste.
- Carrera 19: voz/audio.
- Carrera 20: imagen/diseño.
- Carrera 21: vídeo/producción.
- Criterio: asset generado con manifiesto completo (tenant, proveedor, coste, licencia, checksum).

## Fase 6 — Experiencia de usuario ejecutiva (Carreras 22, 23)
**Objetivo:** operar el sistema por panel y chat.
- Carrera 22: dashboard ejecutivo con datos reales.
- Carrera 23: chat privado con notificaciones/aprobaciones.
- Criterio: misma acción visible y trazable en panel y chat.

## Fase 7 — Autonomía avanzada y hardening (Carreras 24, 25)
**Objetivo:** operación prolongada segura.
- Carrera 24: ciclos persistentes, replanificación, circuit breakers, emergency stop.
- Carrera 25: threat model formal, hardening, DR, SLOs, auditoría de seguridad.
- Criterio: sistema opera dentro de políticas, se recupera ante fallos y pasa pruebas de aislamiento/seguridad.

## Dependencias transversales
- Seguridad y auditoría: presentes desde el diseño, reforzadas en 25.
- Contratos/eventos: versionados desde 02/03.
- Tenant isolation: obligatorio en toda carrera.
- Evidencia verificable: criterio de cierre en todas las carreras.

## Hitos de validación arquitectónica
| Hito | Evidencia mínima | Carrera |
|---|---|---|
| H1 Diseño aprobado | Docs + ADRs + revisión propietario | 01 |
| H2 Control plane mínimo | API goal/plan/task + policy + audit log | 02 |
| H3 Worker ejecuta sandbox | Lease + ejecución + logs + cleanup | 03-04 |
| H4 Aislamiento tenant probado | Tests negativos cross-tenant | 11 |
| H5 Monitor 24/7 real | Scheduler persistente + alerta con evidencia | 18 |
| H6 Multimedia gobernado | Asset con manifiesto y aprobación de publicación | 19-21 |
| H7 Operación ejecutiva | Panel/chat consumen APIs reales | 22-23 |
| H8 Producción endurecida | DR, SLOs, emergency stop, pentest/review | 25 |
