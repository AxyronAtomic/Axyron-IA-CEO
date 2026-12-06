# Integraciones y estrategia de proveedores

## Principio
Todos los servicios externos se conectan mediante adaptadores con contratos internos estables. El núcleo no debe depender de APIs propietarias directamente.

## Categorías
- Modelos LLM/razonamiento y embeddings.
- Voz/audio, imagen y vídeo.
- Cloud/compute/containers/storage.
- Git/GitHub y gestión de proyectos.
- Browser automation y desktop computer-use.
- Redes sociales y analítica.
- CRM, email, calendario, facturación y pagos.
- Observabilidad, alertas y mensajería.

## Registro de integración
Cada conector declara proveedor, versión, capacidades, permisos OAuth/scopes, datos accesibles, límites, coste, región, política de retención, webhook/polling, SLA, fallbacks y procedimiento de revocación.

## Credenciales
OAuth o secretos gestionados en vault; nunca en repositorio, prompts o logs. Tokens por tenant cuando sea posible. Rotación, expiración y revocación documentadas.

## Activación
No conectar cuentas ni incurrir en gasto hasta autorización del propietario. No asumir que una API ofrece funciones que no documenta. Validar ToS, privacidad, licencias y rate limits.
