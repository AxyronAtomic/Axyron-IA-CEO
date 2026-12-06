# Carrera 03 — Infraestructura híbrida

## Propósito
Diseñar y desplegar el Control Plane cloud y workers distribuidos. Garantizar disponibilidad, comunicación autenticada, escalado, colas persistentes y recuperación tras reinicios.

## Alcance y entregables
Infraestructura reproducible; servicios cloud; registro y enrolamiento de workers; heartbeat; colas; almacenamiento; estrategia de despliegue; recuperación y escalado.

## Dependencias
01, 02.

## Criterios de aceptación
Un worker autorizado se registra, ejecuta una tarea permitida, reporta estado y se recupera de desconexión; el núcleo sigue disponible sin el ordenador del propietario.

## Verificación obligatoria
- Pruebas unitarias, integración, seguridad y aceptación aplicables al alcance.
- Evidencia reproducible: comandos, resultados, capturas o referencias de ejecución cuando proceda.
- Documentación de configuración, operación, límites, costes y recuperación.
- Registro de riesgos, decisiones pendientes y trabajo no completado.

## Regla de cierre
La carrera solo se considera completada cuando todos sus criterios aplicables están implementados y verificados en el entorno indicado. Documentación, mocks, interfaces visuales o planes por sí solos no cuentan como funcionalidad terminada. No avanzar a la siguiente carrera sin revisión y aceptación explícita del propietario.
