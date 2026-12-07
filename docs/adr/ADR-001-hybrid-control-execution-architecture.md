# ADR-001 — Arquitectura híbrida Control Plane / Execution Plane

- **Estado:** Aceptada (mandato propietario)
- **Fecha:** 2026-12-06
- **Carrera:** 01
- **Decisores:** Propietario (mandato); Arquitectura Carrera 01 (documentación)

## Contexto
AXYRON AI CEO debe operar 24/7, gestionar múltiples empresas, ejecutar tareas de software/navegación/multimedia y seguir disponible aunque el PC/teléfono del propietario esté apagado. También necesita ejecutar acciones en entornos con herramientas locales (desktop, repos, contenedores, GPU) cuando existan workers autorizados.

## Decisión
Adoptar arquitectura híbrida de dos planos:
- **Control Plane (cloud, persistente):** identidad, políticas, planificación, orquestación, scheduler, colas durables, memoria, auditoría, notificaciones/aprobaciones, presupuestos, registro de tenants y estado de negocio.
- **Execution Plane (distribuido):** workers autenticados y enrolados (CPU, browser, desktop local opcional, ingeniería, deploy, multimedia GPU/CPU, integraciones/monitoring) que ejecutan tareas bajo lease, política y sandbox.

Las interfaces (panel web y chat privado) son clientes del Control Plane y no contienen lógica crítica de autorización.

## Alternativas consideradas
1. **Monolito local en PC del propietario.**
   - Pros: simple al inicio, acceso directo a archivos locales.
   - Contras: no cumple persistencia 24/7; punto único de fallo; acopla operación al dispositivo personal; invalida vigilancia continua.
2. **Solo cloud sin workers distribuidos.**
   - Pros: operación centralizada y simple.
   - Contras: no cubre desktop computer-use local consentido, ejecución cercana a recursos locales, ni workloads GPU/locales específicos; limita soberanía operativa.
3. **Híbrido Control Plane cloud + Execution Plane distribuido (elegida).**
   - Pros: cumple persistencia, aislamiento, escalado por tipo de trabajo, soporte de agente local opcional y continuidad.
   - Contras: mayor complejidad de coordinación, identidad de workers, colas, observabilidad y seguridad.

## Consecuencias
- El estado autoritativo de negocio vive en el Control Plane.
- Los workers son efímeros/reemplazables; reciben leases con TTL y reportan evidencias.
- Toda acción ejecutada por worker requiere identidad, tenant, presupuesto, política y trazabilidad.
- Se requieren contratos API/eventos versionados (ADR-004) y enrolamiento seguro (Carreras 03/04).

## Riesgos
- Complejidad operativa temprana. Mitigación: fases incrementales (Carrera 03/04) y contratos mínimos.
- "Split brain" entre control y ejecución. Mitigación: leases, idempotencia, estado autoritativo en Control Plane.
- Worker comprometido. Mitigación: enrolamiento firmado, revocación, cuarentena, sandbox (ADR-002/ADR-007).

## Seguimiento
- Validar en Carrera 03 con worker registrado + heartbeat + tarea + recuperación.
- Validar en Carrera 04 con ejecución sandbox y limpieza.
