import http from "node:http";
import { randomUUID } from "node:crypto";
import { loadConfig, type AppConfig } from "@axyron/config";
import { createLogger } from "@axyron/observability";

export interface ApiServerOptions {
  config?: AppConfig;
  port?: number;
  host?: string;
}

export interface StartedApiServer {
  server: http.Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

function pickHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  if (typeof value === "string" && value.trim().length > 0) return value;
  return undefined;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers?: Record<string, string>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload).toString(),
    ...headers,
  });
  res.end(payload);
}

export function createApiServer(options: ApiServerOptions = {}): { server: http.Server; config: AppConfig } {
  const config = options.config ?? loadConfig(process.env);
  const logger = createLogger({ level: config.logLevel, service: "control-plane-api" });

  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    const requestId = pickHeader(req.headers[config.requestIdHeader]) ?? pickHeader(req.headers["x-request-id"]) ?? randomUUID();
    const correlationId = pickHeader(req.headers["x-correlation-id"]) ?? requestId;

    const baseHeaders: Record<string, string> = {
      "x-request-id": requestId,
      "x-correlation-id": correlationId,
    };

    try {
      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

      if (method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, {
          ok: true,
          service: "control-plane-api",
          ts: new Date().toISOString(),
          dbProfile: config.dbProfile,
        }, baseHeaders);
        return;
      }

      sendJson(res, 404, {
        ok: false,
        error: {
          code: "NOT_FOUND",
          message: "Route not found",
        },
        requestId,
        correlationId,
      }, baseHeaders);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Internal server error";
      logger.error("request_error", { requestId, correlationId, err, method: req.method, url: req.url });
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          error: {
            code: "INTERNAL_ERROR",
            message,
          },
          requestId,
          correlationId,
        }, baseHeaders);
      } else {
        res.end();
      }
    } finally {
      const durationMs = Date.now() - startedAt;
      logger.info("http_request", {
        method: req.method,
        url: req.url,
        statusCode: res.statusCode,
        durationMs,
        requestId,
        correlationId,
      });
    }
  });

  return { server, config };
}

export async function startServer(options: ApiServerOptions = {}): Promise<StartedApiServer> {
  const { server, config } = createApiServer(options);
  const port = options.port ?? config.port;
  const host = options.host ?? "127.0.0.1";

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    server,
    port: actualPort,
    url,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    }),
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  // Works for both src (strip-types) and dist (.js) execution.
  return entry.endsWith("main.ts") || entry.endsWith("main.js");
}

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const started = await startServer({ config });
  const logger = createLogger({ level: config.logLevel, service: "control-plane-api" });
  logger.info("server_started", { url: started.url, dbProfile: config.dbProfile, env: config.appEnv });

  const shutdown = async (signal: string) => {
    logger.info("server_shutdown", { signal });
    await started.close();
    process.exit(0);
  };

  process.on("SIGINT", () => { void shutdown("SIGINT"); });
  process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
