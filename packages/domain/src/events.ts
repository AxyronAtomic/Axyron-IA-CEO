import { newId, nowIso, payloadHash } from "./primitives.ts";
import type { TenantId } from "./primitives.ts";

export const EVENT_SCHEMA_V1 = "event.v1" as const;
export const EVENT_VERSION_1_0 = "1.0" as const;

export interface EventSubject {
  kind: string;
  id: string;
}

export interface EventEnvelopeV1<TType extends string = string, TPayload = unknown> {
  schema: typeof EVENT_SCHEMA_V1;
  event_id: string;
  event_type: TType;
  event_version: typeof EVENT_VERSION_1_0;
  occurred_at: string;
  tenant_id: TenantId;
  producer: string;
  correlation_id?: string;
  causation_id?: string;
  subject: EventSubject;
  payload: TPayload;
  payload_hash: string;
}

export interface BuildEventInput<TType extends string, TPayload> {
  event_type: TType;
  tenant_id: TenantId;
  producer: string;
  subject: EventSubject;
  payload: TPayload;
  occurred_at?: string;
  correlation_id?: string;
  causation_id?: string;
  event_id?: string;
}

export function buildEventEnvelopeV1<TType extends string, TPayload>(
  input: BuildEventInput<TType, TPayload>,
): EventEnvelopeV1<TType, TPayload> {
  const payload = input.payload;
  const envelope: EventEnvelopeV1<TType, TPayload> = {
    schema: EVENT_SCHEMA_V1,
    event_id: input.event_id ?? newId("evt"),
    event_type: input.event_type,
    event_version: EVENT_VERSION_1_0,
    occurred_at: input.occurred_at ?? nowIso(),
    tenant_id: input.tenant_id,
    producer: input.producer,
    subject: input.subject,
    payload,
    payload_hash: payloadHash(payload),
  };
  if (input.correlation_id) envelope.correlation_id = input.correlation_id;
  if (input.causation_id) envelope.causation_id = input.causation_id;
  return envelope;
}

export function isEventEnvelopeV1(value: unknown): value is EventEnvelopeV1 {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v["schema"] === EVENT_SCHEMA_V1
    && typeof v["event_id"] === "string"
    && typeof v["event_type"] === "string"
    && v["event_version"] === EVENT_VERSION_1_0
    && typeof v["occurred_at"] === "string"
    && typeof v["tenant_id"] === "string"
    && typeof v["producer"] === "string"
    && !!v["subject"] && typeof v["subject"] === "object"
    && typeof (v["subject"] as Record<string, unknown>)["kind"] === "string"
    && typeof (v["subject"] as Record<string, unknown>)["id"] === "string"
    && typeof v["payload_hash"] === "string";
}

export type AxyronEventType =
  | "axyron.goal.created.v1"
  | "axyron.goal.planned.v1"
  | "axyron.goal.replanned.v1"
  | "axyron.goal.evaluated.v1"
  | "axyron.plan.created.v1"
  | "axyron.task.created.v1"
  | "axyron.task.evidence_attached.v1"
  | "axyron.task.evaluated.v1"
  | "axyron.approval.requested.v1"
  | "axyron.approval.decided.v1";

export function eventTypeFor(entity: "goal" | "plan" | "task" | "approval", action: string): `axyron.${typeof entity}.${string}.v1` {
  return `axyron.${entity}.${action}.v1` as `axyron.${typeof entity}.${string}.v1`;
}
