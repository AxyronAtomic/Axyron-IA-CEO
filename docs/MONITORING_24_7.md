# Vigilancia programada 24/7 e inteligencia de oportunidades

## Objetivo
El sistema central debe continuar vigilando aunque el propietario apague el PC/teléfono o cierre el chat. La continuidad depende del Control Plane cloud y de workers disponibles; el agente local solo cubre fuentes del ordenador cuando está conectado y autorizado.

## Dominios vigilados
- Disponibilidad web: HTTP, DNS, TLS/certificados, latencia, errores y expiración.
- Sitios y apps: cambios de contenido/DOM/visual, formularios, flujos críticos y regresiones.
- Infraestructura: workers, colas, servicios, errores, capacidad y consumo.
- Redes sociales: cuentas conectadas, menciones, comentarios, métricas y tendencias según APIs/permisos.
- Mercado: competidores, precios, lanzamientos, noticias, señales de demanda y oportunidades.
- Clientes: tickets, CRM, churn signals y actividad solo mediante conectores autorizados.

## Scheduler y ejecución
Monitores configurables por tenant, fuente, intervalo, ventana horaria, severidad y presupuesto. Scheduler persistente, colas durables, leases, idempotencia, retries con backoff, dead-letter queue, heartbeat y recuperación tras reinicios.

## Detección y alertas
Normalizar eventos; comparar con baseline; correlacionar; deduplicar; clasificar impacto/confianza; conservar evidencia; asignar severidad; recomendar siguiente acción. Alertas críticas se notifican inmediatamente cuando el canal lo permite; resúmenes agrupan eventos informativos.

## Canales
Panel ejecutivo, chat privado y canales externos autorizados. Confirmar entrega, reintentar de forma segura y permitir preferencias por tenant/usuario. No filtrar secretos ni datos de otras empresas.

## Honestidad de cobertura
Mostrar última comprobación, próxima ejecución, fuente, permisos, tasa de éxito y latencia. No afirmar vigilancia continua de una plataforma sin acceso técnico y legal. Respetar APIs oficiales, rate limits, robots/ToS y ventanas de consulta. Algunas fuentes no ofrecen acceso en tiempo real.

## Acciones automáticas
Puede abrir incidente, recopilar evidencia, reiniciar servicios expresamente autorizados o preparar una corrección. Acciones destructivas, financieras, externas o irreversibles requieren aprobación según política.
