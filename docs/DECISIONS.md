# Registro de decisiones (ADR index)

Las decisiones tecnológicas se registran con contexto, problema, opciones, criterios, decisión, consecuencias, riesgos, fecha y responsable. No seleccionar tecnologías por moda ni inventar infraestructura ya disponible.

## Decisiones ya fijadas por el propietario
- Nombre del proyecto: AXYRON AI CEO.
- Repositorio: `AxyronAtomic/Axyron-IA-CEO`.
- Rama de trabajo: `main`; no crear ramas sin permiso.
- Arquitectura: híbrida, núcleo cloud y workers distribuidos.
- Interfaz: panel web + chat privado.
- Runtime autónomo propio; no depender de Claude Code/OpenCode.
- Multiempresa con aislamiento.
- Estudio multimedia central compartido: voz/audio, imagen y vídeo; presupuesto y activos aislados por empresa.
- Vigilancia programada 24/7 persistente con alertas, evidencias y oportunidades.
- Chrome/browser intelligence y desktop computer-use local opcional con consentimiento.
- 25 carreras secuenciales.
- El propietario mantiene autoridad final; acciones críticas requieren aprobación.
- No backups no solicitados; no Actions antes de completar una carrera y autorización.
- No modificar los repositorios AXYRON ATOMIC ni Cyber Core durante la construcción.

## Pendiente de decidir tras discovery
Cloud/hosting; stack frontend/backend; lenguaje principal; base de datos y vector store; event bus/queue; runtime de contenedores; proveedor/es de modelos; almacenamiento; autenticación; canales de notificación; estrategia de despliegue; presupuestos y SLO.
