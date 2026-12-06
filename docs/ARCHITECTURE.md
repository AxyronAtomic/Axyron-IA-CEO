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
