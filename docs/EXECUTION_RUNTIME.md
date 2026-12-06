# Execution Plane: runtime, workers y Computer Use

## Runtime propio
Proporcionar terminal, gestión de procesos, filesystem de workspace, contenedores, artefactos, logs, cancelación y límites de recursos. Claude Code/OpenCode pueden integrarse como adaptadores opcionales, pero no son el runtime ni requisito para operar.

## Worker lifecycle
Provision → enrolment → attestation/identity → capabilities → lease task → validate policy → sandbox execute → emit logs/evidence → cleanup → heartbeat. Workers revocables y con identidad individual.

## Clases de worker
General CPU; navegador Chrome/Chromium; desktop local; ingeniería; deployment; multimedia CPU/GPU; integraciones y monitorización. Cada clase declara capacidades y límites.

## Browser worker
Perfiles aislados por tenant/uso, allowlist de dominios, gestión de sesión autorizada, Playwright/CDP, capturas y trazas. Las páginas son datos no confiables. Acciones transaccionales y publicaciones requieren aprobación apropiada.

## Desktop agent opcional
Instalación explícita, consentimiento visible, lista de aplicaciones/ventanas permitidas, captura bajo demanda, indicador de actividad, pausa inmediata, revocación y desconexión. Sin vigilancia oculta, keylogging general ni extracción de contraseñas.

## Seguridad de ejecución
Sandbox por tarea; egress controlado; secretos entregados solo al proceso que los necesita; límites CPU/RAM/duración; filesystem temporal; no privilegios root por defecto; escaneo de artefactos y logs sin secretos.
