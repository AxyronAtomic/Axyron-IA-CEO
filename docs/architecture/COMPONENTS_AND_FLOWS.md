# Componentes y flujos críticos

Estado: diseño de referencia (Carrera 01).

## Componentes por contenedor

```mermaid
flowchart LR
    subgraph ControlPlane[Control Plane]
        subgraph CEOCore[AI CEO Core]
            GoalSvc[Goal Service]
            PlanSvc[Planning Service]
            DecisionSvc[Decision Log]
            EvalSvc[Evaluation/Replan]
            PolicyChk[Policy Check Client]
        end
        subgraph Orchestration[Orchestrator]
            TaskSvc[Task Service]
            AssignSvc[Assignment/Leasing]
            DepSvc[Dependency Graph]
            Watchdog[Watchdog/Timeouts]
        end
        subgraph RuntimeCtrl[Execution Control]
            WorkerReg[Worker Registry]
            QueueMgr[Queue Manager]
            Scheduler[Scheduler]
            ArtifactReg[Artifact/Evidence Registry]
        end
        subgraph Safety[Safety & Governance]
            IAMSvc[IAM/RBAC]
            PolicyEngine[Policy Engine]
            ApprovalSvc[Approval Service]
            AuditSvc[Audit Service]
            CostSvc[Cost/Budget Engine]
        end
        subgraph Intel[Intelligence]
            ModelGw[Model Gateway]
            MemorySvc[Memory Engine]
            MonitorSvc[Monitoring/Correlation]
            MediaSvc[Media Orchestration]
        end
    end

    subgraph Worker[Worker genérico]
        LeaseClient[Lease Client]
        PolicyGuard[Local Policy Guard]
        Executor[Sandbox Executor]
        ToolRouter[Tool/Adapter Router]
        EvidenceEmit[Evidence Emitter]
        Heartbeat[Heartbeat]
    end

    Scheduler --> QueueMgr
    TaskSvc --> QueueMgr
    QueueMgr --> LeaseClient
    LeaseClient --> PolicyGuard
    PolicyGuard --> Executor
    Executor --> ToolRouter
    Executor --> EvidenceEmit
    EvidenceEmit --> ArtifactReg
    Heartbeat --> WorkerReg
```

## Flujo 1 — Objetivo → plan → ejecución → verificación

```mermaid
sequenceDiagram
    autonumber
    actor Owner as Propietario
    participant UI as Web/Chat
    participant API as API Gateway
    participant CEO as AI CEO Core
    participant POL as Policy/Budget
    participant ORCH as Orchestrator
    participant Q as Queue/Scheduler
    participant W as Worker
    participant AUD as Audit/Evidence

    Owner->>UI: Crea objetivo (tenant, alcance, límites)
    UI->>API: POST /v1/goals
    API->>POL: Validar identidad, tenant, permisos
    POL-->>API: allow
    API->>CEO: Crear objetivo
    CEO->>AUD: Registrar goal.created + decisión
    CEO->>CEO: Descomponer en plan y tareas
    CEO->>POL: Evaluar acciones/budget por tarea
    POL-->>CEO: allow / require_approval / deny
    CEO->>ORCH: Crear tasks (DAG)
    ORCH->>Q: Encolar tasks listas (leaseable)
    Q-->>W: Entregar lease (task + contexto mínimo + TTL)
    W->>W: Validar política local + sandbox
    W->>AUD: Emitir task.started + heartbeat
    W->>W: Ejecutar herramienta/adaptador permitido
    W->>AUD: Publicar evidencias (logs, artifacts, hashes)
    W->>ORCH: task.completed / task.failed + resultado
    ORCH->>CEO: Resultado y evidencias
    CEO->>CEO: Evaluar contra criterios de aceptación
    alt Criterios cumplidos
        CEO->>AUD: Registrar goal.progress/completed
        CEO->>UI: Estado y evidencias
    else Bloqueo o fallo recuperable
        CEO->>ORCH: Replanificar / reintentar con límites
        CEO->>AUD: Registrar decisión de replan
    else Requiere aprobación humana
        CEO->>UI: Solicitud de aprobación (payload + riesgo)
    end
```

## Flujo 2 — Monitor → alerta → acción

```mermaid
sequenceDiagram
    autonumber
    participant S as Scheduler
    participant Q as Queue
    participant MW as Monitoring/Connector Worker
    participant MON as Monitoring Intelligence
    participant POL as Policy/Budget
    participant NOTIF as Notification/Approval
    participant CEO as AI CEO Core
    participant AUD as Audit/Evidence
    actor Owner as Propietario

    S->>Q: Dispara monitor_due (tenant, monitor_id)
    Q-->>MW: Lease de monitor check
    MW->>MW: Ejecutar check autorizado (HTTP/SSL/API/browser/social)
    MW->>AUD: Guardar evidencia (status, latencia, snapshot/hash)
    MW->>MON: Emitir monitor.result
    MON->>MON: Normalizar, comparar baseline, correlacionar, dedupe
    alt Sin incidencia o duplicado
        MON->>AUD: Registrar evento informativo (sin alerta nueva)
    else Incidencia nueva/reabierta
        MON->>AUD: Registrar incident.opened + severidad
        MON->>NOTIF: Crear alerta con evidencia
        NOTIF-->>Owner: Notificar (panel/chat/canal autorizado)
        MON->>CEO: Solicitar recomendación/acción
        CEO->>POL: Evaluar acción propuesta
        alt Acción segura y permitida
            POL-->>CEO: allow
            CEO->>Q: Encolar acción remediadora autorizada
        else Acción crítica o no permitida
            POL-->>CEO: require_approval/deny
            CEO->>NOTIF: Solicitar aprobación o escalar
        end
    end
```

## Flujo 3 — Brief multimedia → generación → publicación

```mermaid
sequenceDiagram
    autonumber
    actor Owner as Propietario/Usuario autorizado
    participant UI as Web/Chat
    participant API as API Gateway
    participant MEDIA as Media Orchestration
    participant POL as Policy/Budget/Rights
    participant Q as Queue
    participant MW as Media Worker
    participant STORE as Artifact Storage
    participant NOTIF as Approval/Notification
    participant CW as Connector Worker (social)
    participant AUD as Audit/Evidence

    Owner->>UI: Crea brief (tenant, marca, objetivo, canal)
    UI->>API: POST /v1/media/briefs
    API->>MEDIA: Registrar brief
    MEDIA->>POL: Validar presupuesto, derechos, consentimiento, política
    POL-->>MEDIA: allow / require_approval / deny
    MEDIA->>Q: Encolar jobs (script/voz/imagen/vídeo/render)
    Q-->>MW: Lease de job multimedia
    MW->>MW: Generar asset con adaptador permitido
    MW->>STORE: Guardar archivo + metadata + checksum
    MW->>AUD: Emitir asset.generated (proveedor, coste, licencia)
    MW->>MEDIA: Job completado
    MEDIA->>MEDIA: QA técnico (existe, formato, duración, legibilidad)
    alt QA falla
        MEDIA->>Q: Reintentar con límites o marcar fallo
    else QA ok
        MEDIA->>NOTIF: Solicitar aprobación de publicación (si aplica)
        NOTIF-->>Owner: Revisar preview + alcance
        Owner->>UI: Aprobar publicación específica
        UI->>API: POST /v1/approvals/{id}/approve
        API->>POL: Validar aprobación (alcance, expiración, actor)
        POL-->>API: válida
        API->>Q: Encolar publicación autorizada
        Q-->>CW: Publicar en canal autorizado
        CW->>AUD: Registrar publicación + IDs externos
        NOTIF-->>Owner: Confirmación con evidencia
    end
```

## Flujo 4 — Aprobación humana (genérico)

```mermaid
sequenceDiagram
    autonumber
    participant SVC as Servicio solicitante (CEO/Orchestrator/Media/Monitor)
    participant POL as Policy Engine
    participant APR as Approval Service
    participant UI as Web/Chat
    actor Owner as Propietario aprobador
    participant AUD as Audit
    participant Q as Queue/Worker

    SVC->>POL: Evaluar acción (tenant, actor, recurso, riesgo, coste)
    POL-->>SVC: require_approval + motivo + campos requeridos
    SVC->>APR: Crear approval_request (payload_hash, alcance, expiración)
    APR->>AUD: approval.requested
    APR->>UI: Mostrar solicitud con contexto y evidencia
    Owner->>UI: Aprueba/Rechaza (acción concreta)
    UI->>APR: Decisión firmada por sesión autenticada
    APR->>POL: Validar vigencia, alcance, actor, payload_hash
    alt Aprobada y válida
        APR->>AUD: approval.granted
        APR->>Q: Emitir comando autorizado (idempotente)
        Q-->>SVC: Ejecutar acción aprobada
        SVC->>AUD: action.executed + resultado
    else Rechazada/expirada/inválida
        APR->>AUD: approval.denied_or_expired
        APR->>SVC: No ejecutar
    end
```

## Trazabilidad mínima por flujo
- Todo flujo lleva `tenant_id`, `correlation_id`, `causation_id`, `actor_id`.
- Toda transición relevante emite evento de dominio y/o registro de auditoría.
- Toda acción externa guarda evidencia (ID externo, respuesta normalizada, hash/artefacto cuando aplique).
