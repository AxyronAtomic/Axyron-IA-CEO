# ADR-003 — Runtime propio; herramientas externas como adaptadores

- **Estado:** Aceptada (mandato propietario)
- **Fecha:** 2026-12-06
- **Carrera:** 01
- **Decisores:** Propietario (mandato); Arquitectura Carrera 01

## Contexto
El sistema debe ejecutar terminal, archivos, procesos, contenedores, Git, navegador y herramientas sin depender de que el usuario abra Claude Code u OpenCode. Se requiere autonomía verificable y control de seguridad/costes.

## Decisión
Construir un runtime propio de ejecución (Execution Plane) con:
- interfaz interna estable para `run_command`, `manage_process`, `workspace_fs`, `container_exec`, `git_ops`, `browser_action`, `desktop_action`, `tool_invoke`;
- adaptadores opcionales para herramientas externas (Claude Code, OpenCode, MCP servers, proveedores LLM/media, GitHub, etc.);
- normalización de resultados/evidencias al contrato interno.

Ninguna capacidad core depende exclusivamente de un vendor externo.

## Alternativas consideradas
1. **Depender de Claude Code/OpenCode como runtime principal.**
   - Pros: velocidad inicial.
   - Contras: lock-in y dependencia operativa; no cumple mandato; menor control de sandbox/auditoría/costes.
2. **Solo scripts ad hoc por tarea.**
   - Pros: flexible.
   - Contras: no reproducible, inseguro, no auditable, difícil de escalar.
3. **Runtime propio con adaptadores opcionales (elegida).**
   - Pros: autonomía, control de políticas, portabilidad, trazabilidad.
   - Contras: mayor inversión inicial.

## Consecuencias
- Carreras 04/05/06 implementan el runtime y registro de herramientas.
- Los adaptadores deben declarar capacidades, límites, coste y confianza.
- Los resultados externos se tratan como datos no confiables hasta validar.

## Riesgos
- Reimplementar demasiado pronto. Mitigación: MVP por capacidades mínimas necesarias por carrera.
- Adaptadores inseguros. Mitigación: manifiesto, allowlist, revisión de procedencia, sandbox (Carrera 06).

## Seguimiento
- Definir contrato `ToolInvocation` y `ExecutionJob` en Carrera 01/02.
- Probar ejecución aislada en Carrera 04.
