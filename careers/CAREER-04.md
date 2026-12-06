# Carrera 04 — Entorno autónomo de ejecución

## Propósito
Crear el runtime propio para ejecutar tareas de software y operaciones sin depender de que el usuario abra Claude Code u OpenCode. Aislar procesos y recursos.

## Alcance y entregables
Terminal controlada; gestor de procesos; contenedores; workspaces; filesystem aislado; límites CPU/RAM/tiempo; artefactos; cancelación; logs; limpieza segura.

## Dependencias
01, 03.

## Criterios de aceptación
Una tarea se ejecuta en un entorno aislado con límites y trazas; los procesos huérfanos se detectan; no hay acceso implícito al host ni a secretos.

## Verificación obligatoria
- Pruebas unitarias, integración, seguridad y aceptación aplicables al alcance.
- Evidencia reproducible: comandos, resultados, capturas o referencias de ejecución cuando proceda.
- Documentación de configuración, operación, límites, costes y recuperación.
- Registro de riesgos, decisiones pendientes y trabajo no completado.

## Regla de cierre
La carrera solo se considera completada cuando todos sus criterios aplicables están implementados y verificados en el entorno indicado. Documentación, mocks, interfaces visuales o planes por sí solos no cuentan como funcionalidad terminada. No avanzar a la siguiente carrera sin revisión y aceptación explícita del propietario.
