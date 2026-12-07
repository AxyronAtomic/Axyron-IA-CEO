# Flujo de desarrollo y reglas de trabajo

## Reglas del propietario
- Trabajar directamente sobre `main`; no crear ramas sin autorización expresa.
- No crear copias de seguridad sin petición expresa.
- CI/CD con GitHub Actions **desbloqueado por mandato del propietario (2026-12-06)**: las pruebas, ejecuciones y trabajos de validación se realizan con GitHub Actions (`.github/workflows/`), con workflows mínimos, auditables y sin secretos hardcodeados.
- Mantener este proyecto separado de AXYRON ATOMIC y AXYRON-Cyber-Core.
- No recortar el alcance, pero documentar límites técnicos, costes, seguridad y dependencias reales.

## Inicio de cada carrera
1. Leer plan maestro y carrera correspondiente.
2. Inspeccionar el estado real del repositorio, entorno y dependencias.
3. Identificar decisiones sin resolver; no inventar stack ni credenciales.
4. Definir plan de implementación y riesgos.
5. Implementar en la carrera actual; no saltar a la siguiente.

## Cierre
Integrar, revisar diffs, ejecutar verificaciones autorizadas, documentar instalación/operación, registrar evidencias, riesgos y tareas pendientes. Actualizar progreso solo con criterios demostrados. Solicitar aceptación humana.

## Git y cambios
Commits descriptivos; cambios acotados y revisables; no sobrescribir trabajo ajeno; no hacer force push; no modificar archivos no relacionados. Mantener historial y auditoría.

## Tests
Elegir pruebas unitarias, integración, contrato, seguridad, aceptación y resiliencia. Si el propietario prohíbe ejecutar pruebas en una tarea concreta, respetarlo y declarar que la verificación queda pendiente; no afirmar que pasó.
