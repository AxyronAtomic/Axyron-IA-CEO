import type { DbClient, TxClient } from "../types.ts";

export type DbLike = DbClient | TxClient;

export function ph(kind: "sqlite" | "pg", index: number): string {
  return kind === "sqlite" ? "?" : `$${index}`;
}

export function placeholders(kind: "sqlite" | "pg", count: number, start = 1): string {
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(ph(kind, start + i));
  return out.join(", ");
}

export function jsonParam(value: unknown): string {
  return JSON.stringify(value);
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try { return JSON.parse(value) as T; } catch { return fallback; }
  }
  // pg jsonb may come back as object
  if (typeof value === "object") return value as T;
  return fallback;
}

export function nowIso(): string {
  return new Date().toISOString();
}
