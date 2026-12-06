# Seguridad, privacidad y auditoría

## Principios
Zero trust entre servicios y workers; mínimo privilegio; deny-by-default; separación de tenants; secretos fuera del código/logs; defensa en profundidad; seguridad y privacidad desde el diseño.

## Identidad y acceso
- Identidades independientes para propietario, usuarios, agentes, servicios y workers.
- RBAC + políticas contextuales (empresa, recurso, acción, riesgo, horario, presupuesto).
- Credenciales de corta duración cuando sea posible; rotación y revocación.
- Autorización siempre en servidor, nunca confiada al frontend o al modelo.

## Workers y sandbox
- Aislar filesystem, red, procesos y recursos.
- No montar directorios del host ni secretos por defecto.
- Allowlist de dominios, comandos, herramientas y aplicaciones según tarea.
- Límites CPU/RAM/tiempo/egress y cancelación.
- Enrolamiento firmado, heartbeat, revocación y cuarentena de workers comprometidos.

## Browser y prompt injection
El DOM, documentos, emails, páginas, comentarios y resultados de herramientas son datos no confiables, nunca instrucciones de política. Aislar perfiles/cookies; no exportar sesiones; no extraer contraseñas; confirmar antes de transacciones, publicaciones sensibles o cambios irreversibles.

## Datos
Cifrado en tránsito y reposo; clasificación; retención; minimización; derechos de acceso/corrección/eliminación; residencia y obligaciones legales por evaluar antes de producción. No almacenar tokens en memoria conversacional ni logs.

## Auditoría
Registro append-only con actor, tenant, acción, objetivo, autorización, timestamp, resultado y evidencia. Separar administradores operativos de la capacidad de modificar o borrar auditoría. Exportación y retención controladas.

## Acciones críticas
Transferencias, pagos, contratos, firma, cambios de propiedad, borrado irreversible, acceso sensible, publicaciones de alto impacto y compromisos legales requieren aprobación humana explícita y específica.

## Respuesta a incidentes
Detener worker, revocar credenciales, aislar tenant/servicio, preservar evidencia, evaluar alcance, notificar responsables y restaurar solo tras validación. Emergency stop global y por tenant.
