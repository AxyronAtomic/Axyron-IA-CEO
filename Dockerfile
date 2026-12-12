# syntax=docker/dockerfile:1

# ---- deps: install workspace dependencies with the lockfile ----
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps ./apps
COPY packages ./packages
COPY infra ./infra
COPY tsconfig*.json ./
RUN npm ci

# ---- build: compile every workspace ----
FROM deps AS build
RUN npm run build

# ---- runtime: only the compiled tree and dependencies ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/apps ./apps
COPY --from=build /app/packages ./packages
COPY --from=build /app/infra ./infra
USER node
EXPOSE 8080
CMD ["node", "apps/control-plane-api/dist/main.js"]
