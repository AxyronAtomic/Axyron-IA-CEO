# Estudio multimedia central compartido

## Objetivo
Un único estudio central sirve a todas las empresas gestionadas, con proveedores intercambiables y aislamiento estricto de recursos, identidad, permisos, licencias y presupuestos por tenant.

## Departamentos
### Voice & Audio
TTS, STT, locuciones, narración, diálogos, podcasts, transcripción, subtítulos, procesamiento y perfiles de voz. Clonación o imitación de una voz identificable exige consentimiento y derechos verificables.

### Image & Design
Texto-a-imagen, imagen-a-imagen, edición, diseño de marca, logos, anuncios, producto, banners, miniaturas, variantes y formatos para redes. Mantener brand kits separados por empresa.

### Video & Production
Texto/imagen-a-vídeo, storyboard, escenas, presentadores/avatares consentidos, edición, montaje, sincronización, música/efectos con licencia, subtítulos, render y transcodificación.

## Orquestación
Brief → objetivo y audiencia → tenant/brand kit → presupuesto y derechos → storyboard/guion → generación por jobs → edición → control de calidad → exportación → aprobación/publicación → analítica.

## Infraestructura
Adaptadores por proveedor; model/provider registry; colas de jobs; workers CPU/GPU; almacenamiento de originales y derivados; metadatos; versiones; reintentos; cancelación; caché; medición de uso y coste.

## Manifiesto de asset
Tenant, proyecto, propietario, tipo, proveedor/modelo, versión, prompt/inputs, derechos/licencia, consentimiento, coste, timestamp, checksum, formatos, relación con assets derivados y estado de revisión.

## Controles
Presupuesto por empresa/campaña/job; límites de duración/resolución; validación de formato y reproducción; moderación; revisión de marca; derechos de autor; consentimiento de personas/voz; aprobación antes de publicación. Nunca declarar finalizado sin archivo real validado.
