import type { DbLike as DbClient } from "./common.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";

export interface EvidenceRow {
  id: string;
  tenant_id: string;
  subject_type: string;
  subject_id: string;
  kind: string;
  uri_ref: string;
  content_hash: string;
  mime_type: string | null;
  size_bytes: number | null;
  producer_type: string;
  producer_id: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

interface EvidenceDbRow {
  id: string;
  tenant_id: string;
  subject_type: string;
  subject_id: string;
  kind: string;
  uri_ref: string;
  content_hash: string;
  mime_type: string | null;
  size_bytes: number | null;
  producer_type: string;
  producer_id: string;
  metadata_json: unknown;
  created_at: string;
}

function map(row: EvidenceDbRow): EvidenceRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    subject_type: row.subject_type,
    subject_id: row.subject_id,
    kind: row.kind,
    uri_ref: row.uri_ref,
    content_hash: row.content_hash,
    mime_type: row.mime_type ?? null,
    size_bytes: row.size_bytes == null ? null : Number(row.size_bytes),
    producer_type: row.producer_type,
    producer_id: row.producer_id,
    metadata: parseJson<Record<string, unknown>>(row.metadata_json, {}),
    created_at: row.created_at,
  };
}

export interface InsertEvidenceInput {
  id: string;
  tenantId: string;
  subjectType: "goal" | "plan" | "task" | "approval" | "incident" | "media_asset";
  subjectId: string;
  kind: string;
  uriRef: string;
  contentHash: string;
  mimeType?: string | null;
  sizeBytes?: number | null;
  producerType: string;
  producerId: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
}

export async function insertEvidence(db: DbClient, input: InsertEvidenceInput): Promise<EvidenceRow> {
  const createdAt = input.createdAt ?? nowIso();
  await db.query(
    `INSERT INTO evidence (
      id, tenant_id, subject_type, subject_id, kind, uri_ref, content_hash, mime_type, size_bytes,
      producer_type, producer_id, metadata_json, created_at
    ) VALUES (
      ${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
      ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}, ${ph(db.kind, 9)}, ${ph(db.kind, 10)},
      ${ph(db.kind, 11)}, ${ph(db.kind, 12)}, ${ph(db.kind, 13)}
    )`,
    [
      input.id,
      input.tenantId,
      input.subjectType,
      input.subjectId,
      input.kind,
      input.uriRef,
      input.contentHash,
      input.mimeType ?? null,
      input.sizeBytes ?? null,
      input.producerType,
      input.producerId,
      jsonParam(input.metadata ?? {}),
      createdAt,
    ],
  );
  const row = await getEvidenceById(db, input.tenantId, input.id);
  if (!row) throw new Error("evidence insert failed");
  return row;
}

export async function getEvidenceById(db: DbClient, tenantId: string, id: string): Promise<EvidenceRow | null> {
  const res = await db.query<EvidenceDbRow>(
    `SELECT * FROM evidence WHERE tenant_id = ${ph(db.kind, 1)} AND id = ${ph(db.kind, 2)}`,
    [tenantId, id],
  );
  return res.rows[0] ? map(res.rows[0]) : null;
}

export async function listEvidenceBySubject(
  db: DbClient,
  tenantId: string,
  subjectType: string,
  subjectId: string,
): Promise<EvidenceRow[]> {
  const res = await db.query<EvidenceDbRow>(
    `SELECT * FROM evidence WHERE tenant_id = ${ph(db.kind, 1)} AND subject_type = ${ph(db.kind, 2)} AND subject_id = ${ph(db.kind, 3)} ORDER BY created_at ASC`,
    [tenantId, subjectType, subjectId],
  );
  return res.rows.map(map);
}
