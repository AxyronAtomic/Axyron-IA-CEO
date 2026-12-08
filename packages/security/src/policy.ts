import type { RiskLevel } from "@axyron/domain";

export type PolicyDecision = "allow" | "deny" | "require_approval";

export type PolicyActionCategory =
  | "payments"
  | "transfers"
  | "contracts"
  | "irreversible_deletion"
  | "ownership_change"
  | "sensitive_publication"
  | "mass_communications"
  | "internal"
  | "other";

export interface PolicyAction {
  /** Stable action identifier, e.g. "payment.execute", "task.create". */
  type: string;
  /** Tenant the action targets. If omitted, the actor tenant is assumed after auth. */
  tenantId?: string;
  /** Optional explicit category. When present, it participates in high-impact detection. */
  category?: PolicyActionCategory | (string & {});
  /** Caller-declared risk. Defaults to "low" when omitted. */
  riskLevel?: RiskLevel;
  /** Explicit high-impact flag. */
  highImpact?: boolean;
  /** Human-readable resource label for messages/audit. */
  resource?: string;
  /** Free-form metadata; used only for explicit flags (e.g. irreversible). */
  metadata?: Record<string, unknown>;
}

export interface PolicyActor {
  tenantId: string;
  actorId: string;
  actorType: "human" | "agent" | "system" | "policy";
  authMode?: string;
}

export interface PolicyContext {
  /** Authenticated identity. Absence or null means missing auth. */
  auth?: PolicyActor | null;
  /** Execution channel. "internal" is required for the low-risk allow path. */
  channel?: "internal" | "external" | "unknown";
  /** ISO timestamp used for deterministic evaluation (reserved for future rules). */
  now?: string;
}

export interface PolicyEvaluation {
  decision: PolicyDecision;
  reasons: string[];
  actionType: string;
  tenantId: string | null;
  riskLevel: RiskLevel;
  requiresApproval: boolean;
  highImpact: boolean;
  matchedRules: string[];
}

export const HIGH_IMPACT_CATEGORIES: readonly PolicyActionCategory[] = [
  "payments",
  "transfers",
  "contracts",
  "irreversible_deletion",
  "ownership_change",
  "sensitive_publication",
  "mass_communications",
] as const;

const HIGH_IMPACT_CATEGORY_SET = new Set<string>(HIGH_IMPACT_CATEGORIES);

interface HighImpactRule {
  id: string;
  reason: string;
  match: (action: NormalizedAction) => boolean;
}

interface NormalizedAction {
  type: string;
  category: string;
  riskLevel: RiskLevel;
  highImpact: boolean;
  tenantId: string | null;
  resource: string;
  metadata: Record<string, unknown>;
}

function normalizeAction(action: PolicyAction): NormalizedAction {
  const type = action.type.trim().toLowerCase();
  const category = (action.category ?? "").trim().toLowerCase();
  const riskLevel: RiskLevel = action.riskLevel ?? "low";
  const tenantId = typeof action.tenantId === "string" && action.tenantId.trim().length > 0
    ? action.tenantId.trim()
    : null;
  const resource = action.resource?.trim() || action.type || "action";
  const metadata = action.metadata && typeof action.metadata === "object" && !Array.isArray(action.metadata)
    ? action.metadata
    : {};
  return {
    type,
    category,
    riskLevel,
    highImpact: action.highImpact === true,
    tenantId,
    resource,
    metadata,
  };
}

function isIrreversibleDelete(action: NormalizedAction): boolean {
  const t = action.type;
  const metaIrreversible = action.metadata["irreversible"] === true;
  const metaPermanent = action.metadata["permanent"] === true;
  const looksDelete = /(delete|purge|destroy|remove)/.test(t);
  const looksPermanent = /(irreversible|permanent|purge|hard_delete|hard-delete)/.test(t);
  return metaIrreversible || metaPermanent || (looksDelete && looksPermanent) || t === "data.purge";
}

const HIGH_IMPACT_RULES: readonly HighImpactRule[] = [
  {
    id: "high_impact.explicit_flag",
    reason: "Action is explicitly marked as high impact",
    match: (a) => a.highImpact || a.riskLevel === "high",
  },
  {
    id: "high_impact.category",
    reason: "Action category is high impact",
    match: (a) => HIGH_IMPACT_CATEGORY_SET.has(a.category),
  },
  {
    id: "high_impact.payments",
    reason: "Payments require approval",
    match: (a) => /(^|\.)(payment|payments|billing\.charge|payout|charge)(\.|$)/.test(a.type),
  },
  {
    id: "high_impact.transfers",
    reason: "Transfers require approval",
    match: (a) => /(^|\.)(transfer|wire|remittance)(\.|$)/.test(a.type) || a.type.includes("funds.transfer"),
  },
  {
    id: "high_impact.contracts",
    reason: "Contracts/legal signatures require approval",
    match: (a) => /(^|\.)(contract|agreement|legal\.sign|signature|sign)(\.|$)/.test(a.type),
  },
  {
    id: "high_impact.irreversible_deletion",
    reason: "Irreversible deletion requires approval",
    match: (a) => isIrreversibleDelete(a),
  },
  {
    id: "high_impact.ownership_change",
    reason: "Ownership/privilege changes require approval",
    match: (a) => /(^|\.)(ownership|owner_change|transfer_ownership|change_owner)(\.|$)/.test(a.type),
  },
  {
    id: "high_impact.sensitive_publication",
    reason: "Sensitive publication requires approval",
    match: (a) =>
      /(^|[._-])(publish|publication)([._-]|$)/.test(a.type) &&
      (a.category === "sensitive_publication" || a.type.includes("sensitive") || a.metadata["sensitive"] === true),
  },
  {
    id: "high_impact.mass_communications",
    reason: "Mass communications require approval",
    match: (a) => (
      a.category === "mass_communications" ||
      /(^|\.)(broadcast|mass_send|bulk_send|mass)(\.|$)/.test(a.type) ||
      (/(^|\.)(email|message|notification|communications?)(\.|$)/.test(a.type) && (a.type.includes("mass") || a.type.includes("bulk") || a.type.includes("broadcast") || a.metadata["mass"] === true))
    ),
  },
] as const;

export function detectHighImpact(action: PolicyAction): { highImpact: boolean; reasons: string[]; matchedRules: string[] } {
  const normalized = normalizeAction(action);
  const reasons: string[] = [];
  const matchedRules: string[] = [];
  for (const rule of HIGH_IMPACT_RULES) {
    if (rule.match(normalized)) {
      matchedRules.push(rule.id);
      if (!reasons.includes(rule.reason)) reasons.push(rule.reason);
    }
  }
  return { highImpact: matchedRules.length > 0, reasons, matchedRules };
}

/**
 * Evaluate a requested action against baseline security/policy rules.
 * Denies missing auth and cross-tenant access. Requires approval for high-impact actions.
 * Allows low-risk internal actions within the authenticated tenant.
 */
export function evaluatePolicy(action: PolicyAction, context: PolicyContext): PolicyEvaluation {
  const normalized = normalizeAction(action);
  const reasons: string[] = [];
  const matchedRules: string[] = [];

  const auth = context.auth ?? null;
  if (!auth || !auth.tenantId || !auth.actorId) {
    reasons.push("Authentication is required");
    matchedRules.push("deny.missing_auth");
    return {
      decision: "deny",
      reasons,
      actionType: normalized.type,
      tenantId: normalized.tenantId,
      riskLevel: normalized.riskLevel,
      requiresApproval: false,
      highImpact: false,
      matchedRules,
    };
  }

  const actorTenant = auth.tenantId.trim();
  const targetTenant = normalized.tenantId ?? actorTenant;
  if (normalized.tenantId && normalized.tenantId !== actorTenant) {
    reasons.push("Cross-tenant access denied");
    matchedRules.push("deny.cross_tenant");
    return {
      decision: "deny",
      reasons,
      actionType: normalized.type,
      tenantId: normalized.tenantId,
      riskLevel: normalized.riskLevel,
      requiresApproval: false,
      highImpact: false,
      matchedRules,
    };
  }

  const impact = detectHighImpact(action);
  if (impact.highImpact) {
    reasons.push(...impact.reasons);
    matchedRules.push(...impact.matchedRules);
    return {
      decision: "require_approval",
      reasons,
      actionType: normalized.type,
      tenantId: targetTenant,
      riskLevel: normalized.riskLevel === "low" ? "high" : normalized.riskLevel,
      requiresApproval: true,
      highImpact: true,
      matchedRules,
    };
  }

  const channel = context.channel ?? "internal";
  const isLowRisk = normalized.riskLevel === "low";
  if (isLowRisk && channel === "internal") {
    reasons.push("Low-risk internal action allowed within tenant");
    matchedRules.push("allow.low_risk_internal");
    return {
      decision: "allow",
      reasons,
      actionType: normalized.type,
      tenantId: targetTenant,
      riskLevel: normalized.riskLevel,
      requiresApproval: false,
      highImpact: false,
      matchedRules,
    };
  }

  // Safe default: authenticated, same-tenant, but not explicitly low-risk/internal.
  reasons.push(
    channel !== "internal"
      ? "Non-internal action requires approval"
      : "Non-low-risk action requires approval",
  );
  matchedRules.push("require_approval.default");
  return {
    decision: "require_approval",
    reasons,
    actionType: normalized.type,
    tenantId: targetTenant,
    riskLevel: normalized.riskLevel,
    requiresApproval: true,
    highImpact: false,
    matchedRules,
  };
}

/** Convenience alias requested by the C02 contract. */
export const evaluate = evaluatePolicy;
