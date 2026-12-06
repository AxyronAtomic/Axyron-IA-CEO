# Administración multiempresa

## Modelo de tenant
Cada empresa es un tenant con ID estable, configuración, usuarios, departamentos, agentes, proyectos, clientes, activos, secretos, presupuestos, políticas, conectores, memoria y auditoría propios.

## Aislamiento
- Tenant ID obligatorio en cada operación y registro.
- Autorización en backend y pruebas negativas cross-tenant.
- Claves/secretos segregados por empresa.
- Workspaces, buckets, colas y perfiles browser aislados o particionados con controles demostrables.
- No compartir memoria, archivos, tokens, métricas privadas ni historial entre empresas.

## Recursos compartidos
El núcleo, orquestador, model gateway y estudio multimedia pueden ser infraestructura compartida, pero toda ejecución debe recibir contexto tenant explícito. Costes, permisos, assets, branding, voces, licencias y presupuestos siguen segregados.

## Vistas ejecutivas
El propietario puede tener una vista agregada autorizada. Los usuarios de una empresa solo ven su tenant. La agregación no debe filtrar datos de detalle entre compañías.

## Ciclo de vida
Alta con verificación de autoridad y configuración; conexión gradual de sistemas; revisión de permisos; suspensión; exportación; offboarding y revocación de tokens.
