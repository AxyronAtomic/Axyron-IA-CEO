import type { EventEnvelopeV1 } from "./events.ts";
import { buildEventEnvelopeV1, eventTypeFor } from "./events.ts";
import type { TenantId } from "./primitives.ts";

export interface OutboxEventRecord {
  outbox_event_id: string;
  tenant_id: TenantId;
  event_id: string;
  event_type: string;
  schema_version: "event.v1";
  event_version: "1.0";
  occurred_at: string;
  producer: string;
  subject_kind: string;
  subject_id: string;
  correlation_id?: string;
  causation_id?: string;
  payload: unknown;
  payload_hash: string;
  status: "pending";
}

export function toOutboxRecord(event: EventEnvelopeV1): OutboxEventRecord {
  const record: OutboxEventRecord = {
    outbox_event_id: event.event_id,
    tenant_id: event.tenant_id,
    event_id: event.event_id,
    event_type: event.event_type,
    schema_version: event.schema,
    event_version: event.event_version,
    occurred_at: event.occurred_at,
    producer: event.producer,
    subject_kind: event.subject.kind,
    subject_id: event.subject.id,
    payload: event.payload,
    payload_hash: event.payload_hash,
    status: "pending",
  };
  if (event.correlation_id) record.correlation_id = event.correlation_id;
  if (event.causation_id) record.causation_id = event.causation_id;
  return record;
}

export interface BuildOutboxEventInput<TPayload> {
  tenant_id: TenantId;
  producer: string;
  entity: "goal" | "plan" | "task" | "approval" | "evidence";
  action: string;
  subject_id: string;
  payload: TPayload;
  occurred_at?: string;
  correlation_id?: string;
  causation_id?: string;
  event_id?: string;
}

export function buildOutboxEvent<TPayload>(input: BuildOutboxEventInput<TPayload>): OutboxEventRecord {
  const event = buildEventEnvelopeV1({
    event_type: eventTypeFor(input.entity === "evidence" ? "task" : input.entity, input.action),
    tenant_id: input.tenant_id,
    producer: input.producer,
    subject: { kind: input.entity, id: input.subject_id },
    payload: input.payload,
    ...(input.occurred_at ? { occurred_at: input.occurred_at } : {}),
    ...(input.correlation_id ? { correlation_id: input.correlation_id } : {}),
    ...(input.causation_id ? { causation_id: input.causation_id } : {}),
    ...(input.event_id ? { event_id: input.event_id } : {}),
  });
  // Preserve the real entity kind in subject (eventTypeFor maps evidence->task for type naming); fix subject kind.
  const fixed: EventEnvelopeV1 = {
    ...event,
    subject: { kind: input.entity, id: input.subject_id },
  };
  // If entity was evidence we still want axyron.task.<action>.v1 naming by default but subject kind evidence.
  // Allow caller to pass action like "evidence_attached" on task; we expose a simpler helper too.
  return toOutboxRecord(fixed);
}

/** Convenience: build outbox record with explicit event type (preferred for clarity). */
export function buildOutboxEventForType<TPayload>(input: {
  tenant_id: TenantId;
  producer: string;
  event_type: string;
  subject_kind: string;
  subject_id: string;
  payload: TPayload;
  occurred_at?: string;
  correlation_id?: string;
  causation_id?: string;
  event_id?: string;
}): OutboxEventRecord {
  const event = buildEventEnvelopeV1({
    event_type: input.event_type,
    tenant_id: input.tenant_id,
    producer: input.producer,
    subject: { kind: input.subject_kind, id: input.subject_id },
    payload: input.payload,
    ...(input.occurred_at ? { occurred_at: input.occurred_at } : {}),
    ...(input.correlation_id ? { correlation_id: input.correlation_id } : {}),
    ...(input.causation_id ? { causation_id: input.causation_id } : {}),
    ...(input.event_id ? { event_id: input.event_id } : {}),
  });
  return toOutboxRecord(event);
}
