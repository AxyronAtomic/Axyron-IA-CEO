# Arquitectura de AXYRON AI CEO

## Objetivo
Arquitectura híbrida, modular, multiempresa y orientada a eventos. Separar control, ejecución, experiencia, datos e integraciones para limitar fallos y evitar dependencia de un proveedor.

## Planos
### Control Plane (cloud)
- AI CEO Core: objetivos, planes, decisiones y supervisión.
- Agent Orchestrator: agentes, tareas, dependencias y políticas.
- API Gateway e identidad: autenticación, autorización y cuotas.
- Model Gateway: selección de modelos y fallback por capacidades/coste.
- Memory Engine: memoria por tenant, proyecto y ámbito.
- Event Bus + durable queues + Scheduler: eventos, tareas diferidas y trabajos persistentes.
- Secrets Vault, Audit Service, Cost/Budget Engine y Observability.
- Notification & Approval Service.

### Execution Plane
Workers efímeros o persistentes autenticados: terminal, contenedores, Git, navegador, desktop local opcional, MCP/skills, desarrollo, despliegue y multimedia CPU/GPU. Cada worker recibe identidad, capacidades, tenant, presupuesto y permisos mínimos.

### Interfaces
Panel ejecutivo web y chat privado. No implementan lógica crítica de autorización en cliente: el backend valida cada operación. Las interfaces consumen contratos versionados y comparten tareas, estados, alertas y aprobaciones.

## Límites de servicio
Cada módulo posee su API, eventos, datos y SLO. Evitar base de datos compartida sin ownership; usar APIs/eventos para cruzar dominios. Separar datos operativos, memoria, archivos multimedia, secretos y auditoría.

## Flujos principales
1. Objetivo → plan → tareas tipadas → asignación a worker → ejecución sandbox → evidencias → evaluación → cierre o replanificación.
2. Monitor → evento normalizado → correlación/dedupe → severidad → alerta → recomendación → aprobación/acción delegada → auditoría.
3. Brief creativo → presupuesto y derechos → storyboard/assets → generación de audio/imagen/vídeo → control de calidad → exportación → publicación autorizada.

## Decisiones tecnológicas pendientes
No fijar framework, cloud, base de datos, broker, proveedor de modelos ni hosting sin discovery de requisitos, presupuesto y entorno. Registrar alternativas y ADR antes de seleccionar.

## Requisitos de calidad
Resiliencia, idempotencia, trazabilidad, versionado de contratos, aislamiento multi-tenant, límites de coste, observabilidad, recuperación y portabilidad de proveedores.

## Artefactos de Carrera 01 (diseño de referencia)

Estos artefactos detallan la arquitectura de referencia. Son diseño documental; no representan infraestructura desplegada ni código implementado.

- [C4 Contexto y Contenedores (L1-L2)](architecture/C4_CONTEXT_CONTAINER.md)
- [Componentes y flujos críticos](architecture/COMPONENTS_AND_FLOWS.md)
- [Catálogo de servicios](architecture/SERVICE_CATALOG.md)
- [Contratos API y eventos](architecture/CONTRACTS.md)
- [Modelo de dominio](architecture/DOMAIN_MODEL.md)
- [Threat model arquitectónico](architecture/THREAT_MODEL.md)
- [Plan de evolución por fases](architecture/EVOLUTION_PLAN.md)
- [ADRs](adr/README.md)

## Límites y decisiones pendientes
- Stack, cloud, DB, broker, auth, storage y model gateway: **PENDIENTE** (ver [ADR-008](adr/ADR-008-technology-decisions-pending.md)).
- Ningún proveedor está acoplado al núcleo; se usan adaptadores (ver [ADR-006](adr/ADR-006-provider-agnostic-adapters.md)).
- La validación de esta carrera es documental (revisión de coherencia interna). No hay pruebas de runtime porque no existe implementación.
