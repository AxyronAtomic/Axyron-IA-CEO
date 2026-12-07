# Threat model arquitectónico (Carrera 01)

Estado: análisis inicial de diseño. Debe revisarse en cada carrera y formalizarse en Carrera 25.

## Activos críticos
- Identidades, sesiones, tokens y secrets por tenant.
- Objetivos, planes, decisiones y aprobaciones.
- Auditoría y evidencias.
- Datos de negocio por empresa (clientes, finanzas, contenidos, métricas).
- Artefactos multimedia y manifiestos de derechos/consentimiento.
- Colas/jobs y estado de workers.

## Superficies de ataque
- API Gateway / BFF (web y chat).
- Event bus y colas.
- Workers y runtime de ejecución (shell, contenedores, navegador, desktop).
- Adaptadores MCP/herramientas externas.
- Conectores SaaS (GitHub, redes, CRM, pagos/facturación).
- Proveedores LLM/media (salidas no confiables).
- Almacenamiento de objetos y metadata.

## STRIDE resumido

| Amenaza | Ejemplo | Impacto | Mitigación de diseño | Carrera responsable |
|---|---|---|---|---|
| Spoofing | Worker falso se registra y recibe tareas | Ejecución no autorizada | Enrolamiento firmado, identidad por worker, mTLS/token corto (PENDIENTE), revocación | 03,04,25 |
| Spoofing | Usuario de tenant A accede a tenant B | Fuga cross-tenant | IAM server-side, tenant_id obligatorio, tests negativos | 02,11,22,25 |
| Tampering | Modificación de auditoría/evidencia | Pérdida de confianza forense | Audit append-only, hashes de evidencia, permisos separados | 07,25 |
| Tampering | Payload de job alterado en cola | Acción indebida | Firma/verificación de mensajes o envelope integrity (PENDIENTE), idempotency, schema validation | 03,08 |
| Repudiation | Acción crítica sin rastro | No accountability | Audit service obligatorio, correlation IDs, approval payload_hash | 02,22,23,25 |
| Information Disclosure | Secretos en logs/prompts | Compromiso de cuentas | Vault, secret_ref, redacción, no secrets en eventos | 03,06,25 |
| Information Disclosure | Fuga cross-tenant en memoria/cache/storage | Incidente grave | Particionado por tenant, claves compuestas, ACLs, pruebas negativas | 07,11,19-21 |
| Denial of Service | Bucles de agentes/reintentos infinitos | Coste/indisponibilidad | Watchdog, límites de retries, budgets, circuit breakers | 08,12,24 |
| Denial of Service | Rate limit externo o abuso de scheduler | Pérdida de cobertura | Backoff, colas, ventanas, cuotas por fuente/tenant | 18,24 |
| Elevation of Privilege | Prompt injection desde web/email/tool output | Acción no autorizada | Tratar contenido externo como dato, policy server-side, allowlists, confirmación humana | 06,15,16,25 |
| Elevation of Privilege | Agente se autoasigna permisos | Control perdido | Policy inmutable para agentes, grants explícitos, no self-escalation | 02,08,24,25 |

## Riesgos arquitectónicos prioritarios

| ID | Riesgo | Prob. | Impacto | Mitigación | Estado |
|---|---|---|---|---|---|
| R-01 | Fuga cross-tenant | Media | Crítico | ADR-002, scoping obligatorio, tests negativos, revisión | Abierto |
| R-02 | Prompt injection en browser/social/web | Alta | Alto | Contenido no confiable, allowlists, approvals, sandbox | Abierto |
| R-03 | Ejecución de herramientas no confiables | Media | Alto | Registry + manifiestos + sandbox + procedencia (Carrera 06) | Abierto |
| R-04 | Coste descontrolado (LLM/media/retries) | Alta | Alto | Budget engine, cuotas, rate limits, kill switches | Abierto |
| R-05 | Worker comprometido | Media | Crítico | Enrolamiento, revocación, cuarentena, least privilege | Abierto |
| R-06 | Pérdida de trazabilidad | Media | Alto | ADR-007, correlation IDs, evidence refs | Abierto |
| R-07 | Dependencia de proveedor | Media | Medio | ADR-006, adaptadores, contratos internos | Abierto |
| R-08 | Falsa sensación de autonomía/monitorización | Alta | Alto | No simular; estados y cobertura real visibles | Abierto |

## Controles mínimos obligatorios antes de producción
- MFA para propietario/admin (PENDIENTE selección IdP).
- Vault + rotación + no secretos en logs.
- Aislamiento tenant probado con casos negativos.
- Emergency stop global y por tenant/worker.
- Auditoría append-only y retención definida.
- Backups/restore probados (cuando exista infraestructura).
- Política de aprobación aplicada en servidor para acciones críticas.
