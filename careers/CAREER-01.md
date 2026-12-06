# Carrera 01 — Arquitectura y diseño del sistema

## Propósito
Definir la arquitectura de referencia antes de implementar servicios. Separar Control Plane, Execution Plane, interfaces y adaptadores; documentar límites, contratos, flujos, modelo de datos, decisiones tecnológicas y amenazas.

## Alcance y entregables
Mapa de contexto y contenedores; diagramas de componentes y secuencias; catálogo de servicios; contratos API/eventos; modelo de dominio inicial; ADRs con alternativas y criterios; plan de evolución.

## Dependencias
Ninguna; es la base de todas.

## Criterios de aceptación
Cada servicio tiene responsabilidad y límites claros; los flujos críticos están trazados; decisiones pendientes aparecen como pendientes, no como hechos; no se acoplan proveedores concretos al núcleo.

## Verificación obligatoria
- Pruebas unitarias, integración, seguridad y aceptación aplicables al alcance.
- Evidencia reproducible: comandos, resultados, capturas o referencias de ejecución cuando proceda.
- Documentación de configuración, operación, límites, costes y recuperación.
- Registro de riesgos, decisiones pendientes y trabajo no completado.

## Regla de cierre
La carrera solo se considera completada cuando todos sus criterios aplicables están implementados y verificados en el entorno indicado. Documentación, mocks, interfaces visuales o planes por sí solos no cuentan como funcionalidad terminada. No avanzar a la siguiente carrera sin revisión y aceptación explícita del propietario.
