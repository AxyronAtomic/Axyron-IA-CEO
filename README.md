# AXYRON AI CEO

**Autonomous AI Executive Platform** — sistema operativo empresarial persistente, multiagente y multiempresa para dirigir operaciones, desarrollar software, investigar la web, supervisar redes sociales, producir multimedia y vigilar negocios 24/7.

> Estado actual: bootstrap técnico de C02 (Fase 0/Fase 1 inicial) en `main`. **No hay funcionalidad de producto verificada como completa**. La verificación real se hace en GitHub Actions (Linux x86_64).

## Target de ejecución

- **Target real:** Linux x86_64 (GitHub Actions `ubuntu-latest`, Node 22).
- **Entorno local Android/proot:** no es target de validación. `node`/`npm` pueden colgar en este entorno; la evidencia válida es el CI verde en GitHub Actions.

## Qué incluye este bootstrap

- Monorepo npm workspaces + TypeScript (`NodeNext`, strict).
- Paquetes base: `config`, `observability`, `domain`, `contracts`, `db`, `queue`, `security`, `application`.
- DB multi-tenant con adaptador SQLite local (`node:sqlite`) y adaptador Postgres (pg) para perfil local-pg/prod.
- Migraciones SQL versionadas (`packages/db/src/migrations/{sqlite,pg}/001_init.sql`) con tablas append-only protegidas por triggers.
- API mínima (`apps/control-plane-api`) con `GET /health`.
- Tests con `node:test` + `--experimental-strip-types`.
- CI GitHub Actions (typecheck + build + test).

## Requisitos

- Node.js >= 22
- npm (CI usa `npm install`; no hay lockfile comprometido en este bootstrap)

## Variables de entorno

Ver `.env.example`. No commitear `.env` ni secretos.

Variables principales:
- `APP_ENV` (default `development`)
- `PORT` (default `3000`)
- `LOG_LEVEL` (`debug|info|warn|error`)
- `DB_PROFILE` (`local-sqlite`|`local-pg`)
- `SQLITE_PATH` (default `./data/axyron.db`)
- `DATABASE_URL` / `PGHOST` / `PGPORT` / `PGDATABASE` / `PGUSER` / `PGPASSWORD` (perfil Postgres)
- `AUTH_MODE` (`local-owner`, MVP)

## Comandos (Linux x86_64 / CI)

```bash
npm install
npm run lint
npm run typecheck
npm run build
npm test
```

Ejecutar migraciones (perfil SQLite por defecto):

```bash
npm run migrate
```

Levantar API (dev, TS strip-types):

```bash
npm run dev
# GET http://127.0.0.1:3000/health
```

Levantar API compilada (después de build):

```bash
npm run start
```

Migración sobre build compilado:

```bash
npm run migrate:compiled
```

## Notas de seguridad / operación

- Sin secretos en repo. `.env.example` solo contiene placeholders.
- `infra/scripts/check-no-secrets.mjs` hace un escaneo básico (no reemplaza secret scanning real).
- Logs estructurados JSON con redacción básica de campos sensibles.
- `audit_events`, `task_attempts`, `decisions`, `evidence`, `approval_decisions` son append-only por triggers.
- No se ejecutan comandos destructivos ni se usa infraestructura de pago fuera de la ya configurada.

## Documentación

- [Plan maestro y 25 carreras](AI_CEO_MASTER_PLAN.md)
- [Diseño C02 AI CEO Core](docs/architecture/CAREER-02-DESIGN.md)
- [Arquitectura](docs/ARCHITECTURE.md)
- [Progreso verificable](docs/PROGRESS.md)
- [ADR](docs/adr/README.md)

## Reglas de repositorio

Trabajar en `main`; no crear ramas ni copias de seguridad sin autorización. CI/CD con GitHub Actions **desbloqueado por mandato del propietario (2026-12-06)**. No modificar repositorios externos de AXYRON ATOMIC ni AXYRON-Cyber-Core durante este proyecto.
