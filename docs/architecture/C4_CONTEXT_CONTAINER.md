# C4 — Contexto y Contenedores (Nivel 1-2)

Estado: diseño de referencia (Carrera 01). No representa infraestructura desplegada.

## Nivel 1 — Contexto del sistema

```mermaid
flowchart LR
    Owner[Propietario / Operador humano]
    Staff[Usuarios de empresa autorizados]

    subgraph AXYRON[AXYRON AI CEO]
        System[Sistema AXYRON AI CEO\nControl Plane + Execution Plane]
    end

    LLM[Proveedores LLM/embeddings\n(vía adaptador)]
    Media[Proveedores voz/imagen/vídeo\n(vía adaptador)]
    Social[APIs redes sociales\n(vía conectores autorizados)]
    Web[Webs/APIs/servicios externos\nmonitorizados]
    GitHub[GitHub/Git\n(vía adaptador)]
    Msg[Canales de notificación\n(email/chat/push, PENDIENTE)]
    Pay[Facturación/pagos/CRM\n(vía conectores autorizados)]

    Owner -->|objetivos, aprobaciones, políticas| System
    Staff -->|consultas y operaciones según RBAC| System
    System -->|planes, alertas, evidencias, solicitudes de aprobación| Owner
    System -->|tareas de razonamiento/generación| LLM
    System -->|jobs multimedia| Media
    System -->|publicación/lectura autorizada| Social
    System -->|sondeos/monitorización autorizada| Web
    System -->|operaciones Git autorizadas| GitHub
    System -->|notificaciones| Msg
    System -->|datos financieros/CRM autorizados| Pay
```

### Actores y sistemas externos
| Actor/Sistema | Tipo | Interacción | Confianza |
|---|---|---|---|
| Propietario | Humano | Define objetivos, aprueba acciones críticas, configura políticas, emergency stop | Alta (autenticado, MFA PENDIENTE) |
| Usuario de empresa | Humano | Opera dentro de su tenant/RBAC | Media (autenticado) |
| Proveedores LLM/media | Externo | Capacidades de modelo/generación vía adaptador | Baja (salida no confiable) |
| GitHub/Git | Externo | Repos, issues, PRs, commits autorizados | Media (API autenticada) |
| Redes sociales | Externo | Métricas/contenido/publicación según scopes | Baja/media (API + contenido no confiable) |
| Web/servicios monitorizados | Externo | Fuentes de monitoreo/competencia | No confiable (dato, no instrucción) |
| Canales notificación | Externo | Entrega de alertas/aprobaciones | Media |
| Sistemas de negocio (CRM/facturación/pagos) | Externo | Datos operativos/financieros autorizados | Media (contractual/API) |

## Nivel 2 — Contenedores

```mermaid
flowchart TB
    Owner[Propietario / Usuario]

    subgraph CP[Control Plane - Cloud persistente]
        WebUI[Web Executive Panel\nSPA/SSR PENDIENTE]
        ChatUI[Private Chat Interface\nweb/chat adapter PENDIENTE]
        APIGW[API Gateway / BFF\nAuthN, rate limit, routing]
        IAM[IAM & Policy Engine\nRBAC, ABAC, approvals]
        CEO[AI CEO Core\nobjetivos, planes, decisiones]
        ORCH[Agent Orchestrator\nasignación, dependencias, supervisión]
        SCHED[Scheduler & Durable Queues\ncron/interval, leases, retries]
        MODEL[Model Gateway\nrouting, fallback, coste]
        MEM[Memory Engine\nhechos/preferencias/decisiones]
        TENANT[Tenant & Business Registry\nempresas, presupuestos, config]
        MON[Monitoring Intelligence\nnormalización, dedupe, severidad]
        MEDIA[Media Orchestration Service\nbriefs, jobs, assets, QA]
        NOTIF[Notification & Approval Service\ncanales, aprobaciones, escalado]
        AUDIT[Audit & Evidence Service\nappend-only, trazabilidad]
        COST[Cost/Budget Engine\ncuotas, consumo, alertas]
        BUS[Event Bus\nhechos de dominio versionados]
        DB[(Operational Store\nPENDIENTE)]
        VEC[(Memory Index/Vector Store\nPENDIENTE)]
        OBJ[(Object/Artifact Storage\nPENDIENTE)]
        VAULT[(Secrets Vault/KMS\nPENDIENTE)]
    end

    subgraph EP[Execution Plane - Workers distribuidos]
        WGEN[General Worker\nCPU]
        WBROW[Browser Worker\nChrome/Chromium]
        WDESK[Desktop Agent opcional\nconsentido local]
        WDEV[Software Engineering Worker]
        WDEP[Deployment Worker]
        WMEDIA[Multimedia Worker CPU/GPU]
        WCON[Connector/Monitoring Worker]
    end

    subgraph EXT[Sistemas externos]
        LLM[LLM/Embedding Providers]
        MPROV[Media Providers]
        GH[GitHub/Git]
        SOCIAL[Social APIs]
        WEBEXT[Web/Services monitored]
        BIZ[CRM/Facturación/Pagos]
    end

    Owner --> WebUI
    Owner --> ChatUI
    WebUI --> APIGW
    ChatUI --> APIGW
    APIGW --> IAM
    APIGW --> CEO
    APIGW --> TENANT
    APIGW --> NOTIF
    APIGW --> AUDIT

    CEO --> ORCH
    CEO --> MEM
    CEO --> MODEL
    CEO --> COST
    ORCH --> SCHED
    ORCH --> BUS
    SCHED --> BUS
    MON --> BUS
    MEDIA --> SCHED
    NOTIF --> BUS
    AUDIT --> DB

    CEO --> DB
    ORCH --> DB
    TENANT --> DB
    MEM --> DB
    MEM --> VEC
    MEDIA --> DB
    MEDIA --> OBJ
    MON --> DB
    COST --> DB
    IAM --> VAULT
    WGEN --> VAULT

    BUS --> WGEN
    BUS --> WBROW
    BUS --> WDESK
    BUS --> WDEV
    BUS --> WDEP
    BUS --> WMEDIA
    BUS --> WCON

    WGEN --> APIGW
    WBROW --> APIGW
    WDESK --> APIGW
    WDEV --> APIGW
    WDEP --> APIGW
    WMEDIA --> APIGW
    WCON --> APIGW

    MODEL --> LLM
    WMEDIA --> MPROV
    WDEV --> GH
    WCON --> SOCIAL
    WCON --> WEBEXT
    WBROW --> WEBEXT
    WCON --> BIZ
```

## Notas de diseño
- **Fuente de verdad:** Control Plane. Los workers no son autoritativos sobre estado de negocio.
- **Comunicación:** comandos/consultas por API autenticada; hechos por Event Bus; ejecución por colas/leases.
- **Aislamiento:** `tenant_id` en toda llamada y mensaje (ADR-002).
- **Sin stack fijado:** DB/bus/object storage/vault/hosting son PENDIENTE (ADR-008).
- **Interfaces:** web y chat usan los mismos servicios; no bypassean IAM/Policy.
