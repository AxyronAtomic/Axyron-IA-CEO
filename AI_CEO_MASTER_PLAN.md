# AXYRON AI CEO — Plan maestro del proyecto

**Repositorio:** AxyronAtomic/Axyron-IA-CEO  
**Rama de trabajo:** `main`  
**Estado inicial:** planificación y documentación. No hay implementación de producto verificada por este documento.  
**Idioma rector de documentación:** español; nombres de módulos y contratos técnicos pueden mantenerse en inglés.

## 1. Visión
Construir un sistema operativo empresarial basado en IA, persistente, multiagente y multiempresa que actúe como director ejecutivo digital y mano derecha del propietario. Debe investigar, planificar, delegar, desarrollar software, operar procesos autorizados, producir contenido multimedia, vigilar continuamente fuentes digitales y presentar decisiones, evidencias y alertas en un panel web y chat privado.

El propietario humano conserva la autoridad legal y final. El AI CEO opera con mandatos, permisos y presupuestos delegados. No puede autoelevar privilegios, eliminar auditorías, eludir controles ni asumir compromisos legales/financieros reservados al propietario.

## 2. Principios no negociables
1. Proyecto independiente: no modificar ni absorber los repositorios AXYRON ATOMIC ni AXYRON-Cyber-Core durante la construcción de este proyecto. Podrán conectarse después mediante integraciones explícitas.
2. Arquitectura híbrida: Control Plane cloud persistente + Execution Plane de workers distribuidos y agente local opcional.
3. Autonomía real y verificable: runtime propio para terminal, archivos, procesos, contenedores, Git, navegador y herramientas. No depender de que el usuario abra Claude Code u OpenCode. Pueden existir adaptadores opcionales, nunca dependencia exclusiva.
4. Persistencia: tareas, colas, estados, programaciones y alertas sobreviven cierres de sesión y reinicios; el sistema central no depende del PC o teléfono del propietario.
5. Multiempresa con aislamiento fuerte de datos, credenciales, presupuestos, proyectos, clientes, recursos y auditoría.
6. Estudio multimedia central compartido: voz/audio, imágenes y vídeo, con identidad, assets, permisos, licencias y presupuesto aislados por empresa.
7. Vigilancia programada 24/7: monitorización de webs, servicios, redes conectadas, mercado, competidores y señales comerciales; alertas priorizadas y evidencias.
8. Chrome/browser intelligence y desktop computer-use con sesiones y equipos autorizados, permisos visibles y revocables.
9. Proveedores intercambiables para modelos, voz, imagen, vídeo, almacenamiento y conectores. Evitar lock-in en el núcleo.
10. Seguridad por diseño, mínimo privilegio, sandbox, secretos protegidos, auditoría resistente a manipulación y controles de coste.
11. No simular capacidades. Un mock se identifica como mock. No declarar un trabajo, integración, archivo o despliegue completado sin evidencia.
12. Progreso basado únicamente en funcionalidades implementadas y verificadas, no en líneas escritas, tareas planeadas o commits cosméticos.

## 3. Autoridad, autonomía y límites
- Niveles: supervisado, autónomo limitado y autónomo avanzado; cada nivel se configura por empresa, agente, herramienta y acción.
- Acciones ordinarias permitidas: investigación, análisis, planificación, generación de borradores, tareas internas y operaciones expresamente delegadas.
- Aprobación humana obligatoria según política para transferencias, pagos, contratación, firma/aceptación de términos, compromisos legales, cambios de propiedad, publicaciones sensibles, comunicaciones masivas, borrado irreversible, acceso a datos restringidos y acciones de alto impacto.
- Las aprobaciones deben ser específicas, informadas, vinculadas a un payload/alcance, tener expiración y quedar auditadas. Una aprobación no concede permisos futuros generales.
- Emergency stop global y por empresa/worker; revocación de tokens y aislamiento de worker comprometido.

## 4. Arquitectura lógica
### Control Plane (cloud)
AI CEO Core; Agent Orchestrator; Model Gateway; Memory Engine; API Gateway; IAM/policies; Secrets Vault; Event Bus; Task Scheduler; durable queues; tenant/business registry; monitoring/observability; notification and approval service; audit service; cost/budget engine.

### Execution Plane (distribuido)
Workers autenticados y enrolados; terminal/process runtime; container runtime; workspaces/filesystem aislados; Git/GitHub adapters; browser workers Chrome/Chromium; Desktop Agent local opcional; MCP/tools/skills runtime; software engineering workers; deployment workers; multimedia workers CPU/GPU; connectors workers para redes y fuentes externas.

### Interfaces
Panel ejecutivo web responsive y chat privado. Ambas interfaces consumen los mismos servicios y datos reales, con RBAC y trazabilidad. Notificaciones, informes, tareas y aprobaciones se reflejan coherentemente en ambas.

### Integración
APIs versionadas y eventos tipados. Adaptadores para proveedores externos. Ningún proveedor debe convertirse en dependencia interna irreversible. Integraciones externas requieren credenciales y permisos concedidos por el propietario.

## 5. Equipo directivo y departamentos
CEO central; CFO; CTO; COO; CMO; responsable comercial/CCO; Seguridad; Investigación/Inteligencia; Ingeniería de software; Nuevos negocios; Web Intelligence; Desktop Operations; Social Intelligence; Web Quality/Monitoring; Voice & Audio; Image & Design; Video & Production. Los agentes especializados tienen mandato, herramientas permitidas, presupuesto, indicadores, supervisor y escalado.

## 6. Las 25 carreras
Cada carrera tiene un documento individual en `careers/`. La secuencia es una dependencia de entrega, no una promesa de fechas:

| # | Carrera | Documento |
|---:|---|---|
| 01 | Arquitectura y diseño del sistema | [CAREER-01](careers/CAREER-01.md) |
| 02 | AI CEO Core | [CAREER-02](careers/CAREER-02.md) |
| 03 | Infraestructura híbrida | [CAREER-03](careers/CAREER-03.md) |
| 04 | Entorno autónomo de ejecución | [CAREER-04](careers/CAREER-04.md) |
| 05 | Repositorios y fábrica de desarrollo | [CAREER-05](careers/CAREER-05.md) |
| 06 | Herramientas, MCP y Skills | [CAREER-06](careers/CAREER-06.md) |
| 07 | Memoria empresarial | [CAREER-07](careers/CAREER-07.md) |
| 08 | Orquestación multiagente | [CAREER-08](careers/CAREER-08.md) |
| 09 | Equipo directivo y departamentos | [CAREER-09](careers/CAREER-09.md) |
| 10 | Fábrica autónoma de software | [CAREER-10](careers/CAREER-10.md) |
| 11 | Administración multiempresa | [CAREER-11](careers/CAREER-11.md) |
| 12 | Inteligencia financiera | [CAREER-12](careers/CAREER-12.md) |
| 13 | Marketing, ventas y clientes | [CAREER-13](careers/CAREER-13.md) |
| 14 | Creación autónoma de negocios | [CAREER-14](careers/CAREER-14.md) |
| 15 | Chrome Browser Intelligence | [CAREER-15](careers/CAREER-15.md) |
| 16 | Desktop Vision & Computer Use | [CAREER-16](careers/CAREER-16.md) |
| 17 | Social Media Intelligence | [CAREER-17](careers/CAREER-17.md) |
| 18 | Web Monitoring & Competitive Intelligence | [CAREER-18](careers/CAREER-18.md) |
| 19 | AI Voice & Audio Generation | [CAREER-19](careers/CAREER-19.md) |
| 20 | AI Image Generation & Design | [CAREER-20](careers/CAREER-20.md) |
| 21 | AI Video Generation & Production | [CAREER-21](careers/CAREER-21.md) |
| 22 | Panel ejecutivo web | [CAREER-22](careers/CAREER-22.md) |
| 23 | Chat privado y comunicación | [CAREER-23](careers/CAREER-23.md) |
| 24 | Autonomía avanzada | [CAREER-24](careers/CAREER-24.md) |
| 25 | Seguridad, auditoría y producción | [CAREER-25](careers/CAREER-25.md) |

## 7. Vigilancia 24/7
El scheduler ejecuta monitores persistentes con intervalos configurables por fuente, prioridades, ventanas de mantenimiento y límites de consulta. Fuentes: disponibilidad HTTP/SSL/DNS, páginas y cambios de contenido/visual, aplicaciones, APIs, redes sociales conectadas, tendencias, competidores, clientes, mercado e infraestructura. El motor correlaciona eventos, deduplica alertas, asigna severidad, conserva evidencia, recomienda acciones y notifica al panel/chat. La frecuencia depende de APIs, rate limits, permisos, términos y disponibilidad; no prometer tiempo real cuando la fuente no lo permite.

## 8. Estudio multimedia central
Servicio común para todas las empresas: Voice/Audio (TTS, STT, locución, edición), Image (text/image-to-image, diseño, edición), Video (text/image-to-video, storyboard, escenas, avatar consentido, edición, subtítulos y render). Recursos, perfiles de marca, voces, licencias, prompts, archivos, costes y permisos se segregan por tenant. Adaptadores intercambiables; colas de generación, reintentos, control de coste, validación de artefactos y catálogo de assets.

## 9. Metodología de trabajo
- Trabajar directamente en `main`; no crear ramas salvo autorización expresa posterior.
- No crear copias de seguridad sin petición expresa.
- CI/CD con GitHub Actions desbloqueado por mandato del propietario (2026-12-06): las pruebas, ejecuciones y trabajos de validación se realizan con GitHub Actions; workflows mínimos, auditables y sin secretos hardcodeados.
- Antes de implementar: inspeccionar repositorio, entorno, restricciones, tecnologías existentes y estado real. No asumir hosting, proveedor de modelos, base de datos o stack sin decisión/inspección.
- Una carrera por vez. Completar implementación, integración, verificación, documentación, seguridad y criterios de aceptación antes de pasar a la siguiente; solicitar aceptación del propietario.
- Mantener README y PROGRESS actualizados solo con resultados comprobados.
- No ejecutar pruebas si el propietario lo prohíbe para una tarea concreta; documentar la verificación alternativa y el riesgo pendiente.
- No desplegar, contratar servicios, consumir créditos, publicar contenido ni usar credenciales sin autorización correspondiente.

## 10. Estado inicial
- Repositorio creado y rama `main` confirmada.
- Documentación fundacional: en preparación/creación en este commit.
- Arquitectura implementada: 0% verificado.
- Funcionalidades de producto implementadas: 0% verificado.
- Carrera 01: pendiente de iniciar análisis técnico del repositorio/entorno y aceptación del diseño.

## 11. Definición de terminado de una carrera
Código integrado; contratos y migraciones coherentes; pruebas pertinentes ejecutadas y resultados conservados; controles de seguridad; documentación de instalación/operación; métricas y logs; manejo de errores y recuperación; criterios de aceptación demostrados; limitaciones y riesgos declarados. Si falta cualquiera de los requisitos esenciales, la carrera sigue abierta.
