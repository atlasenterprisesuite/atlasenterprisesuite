/** ATLAS Growth Engine F1 — pure, deterministic lead qualification. No network or persistence. */
export type LeadStage = 'new' | 'qualified' | 'enrolled' | 'customer';
export interface GrowthLead {
  tenantId: string;
  leadId: string;
  stage: LeadStage;
  consentToContact: boolean;
  verifiedTenantAccess: boolean;
}
export type GrowthDecision =
  | { allowed: true; nextStage: LeadStage }
  | { allowed: false; reason: 'INVALID_INPUT' | 'ACCESS_DENIED' | 'CONSENT_REQUIRED' | 'INVALID_TRANSITION' };
const transitions: Readonly<Record<LeadStage, readonly LeadStage[]>> = {
  new: ['qualified'], qualified: ['enrolled'], enrolled: ['customer'], customer: []
};
export function transitionGrowthLead(lead: GrowthLead, requested: LeadStage, actorTenantId: string): GrowthDecision {
  if (!lead || typeof lead.tenantId !== 'string' || !lead.tenantId.trim() ||
      typeof lead.leadId !== 'string' || !lead.leadId.trim() ||
      typeof lead.consentToContact !== 'boolean' ||
      typeof lead.verifiedTenantAccess !== 'boolean' ||
      !Object.prototype.hasOwnProperty.call(transitions, lead.stage) ||
      !Object.prototype.hasOwnProperty.call(transitions, requested)) {
    return { allowed: false, reason: 'INVALID_INPUT' };
  }
  if (!lead.verifiedTenantAccess || !actorTenantId || lead.tenantId !== actorTenantId) {
    return { allowed: false, reason: 'ACCESS_DENIED' };
  }
  if (!lead.consentToContact && requested !== 'qualified') {
    return { allowed: false, reason: 'CONSENT_REQUIRED' };
  }
  if (!transitions[lead.stage].includes(requested)) {
    return { allowed: false, reason: 'INVALID_TRANSITION' };
  }
  return { allowed: true, nextStage: requested };
}

/**
 * UI/domain preview only. Even a well-formed consent reference and a true
 * verifiedTenantAccess flag are untrusted caller data. This function NEVER
 * grants permission to mutate CRM, contact a person, or enroll a customer.
 */
export type GrowthLeadPreview =
  | { status: 'blocked'; reason: 'INVALID_INPUT' | 'ACCESS_DENIED' | 'CONSENT_EVIDENCE_REQUIRED'; nextStage: LeadStage | null; canWrite: false }
  | { status: 'review_required'; reason: 'SERVER_AUTHORIZATION_REQUIRED'; nextStage: LeadStage; canWrite: false }
  | { status: 'complete'; reason: 'NO_NEXT_STAGE'; nextStage: null; canWrite: false };

export interface GrowthConsentReference {
  referenceId: string;
  tenantId: string;
  leadId: string;
  purpose: 'contact';
  status: 'granted';
  recordedAt: string;
}

function isValidConsentReference(value: unknown, lead: GrowthLead): value is GrowthConsentReference {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.referenceId === 'string' && record.referenceId.trim().length > 0 &&
    record.tenantId === lead.tenantId && record.leadId === lead.leadId &&
    record.purpose === 'contact' && record.status === 'granted' &&
    typeof record.recordedAt === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(record.recordedAt) &&
    Number.isFinite(Date.parse(record.recordedAt));
}

/**
 * Preview the next commercial stage without claiming server authorization.
 * Server must independently establish auth/session, membership, tenant-scoped
 * RBAC/RLS, consent provenance/revocation and transactional audit before any
 * write or outreach. Does not use any provider, network, or persistence.
 */
export function previewNextGrowthLeadStep(
  lead: GrowthLead,
  actorTenantId: string,
  consentReference?: unknown
): GrowthLeadPreview {
  if (!lead || typeof lead.tenantId !== 'string' || !lead.tenantId.trim() ||
      typeof lead.leadId !== 'string' || !lead.leadId.trim() ||
      typeof lead.consentToContact !== 'boolean' || typeof lead.verifiedTenantAccess !== 'boolean' ||
      !Object.prototype.hasOwnProperty.call(transitions, lead.stage) ||
      typeof actorTenantId !== 'string' || !actorTenantId.trim()) {
    return { status: 'blocked', reason: 'INVALID_INPUT', nextStage: null, canWrite: false };
  }
  if (lead.tenantId !== actorTenantId || !lead.verifiedTenantAccess) {
    return { status: 'blocked', reason: 'ACCESS_DENIED', nextStage: null, canWrite: false };
  }
  const nextStage = transitions[lead.stage][0] ?? null;
  if (!nextStage) return { status: 'complete', reason: 'NO_NEXT_STAGE', nextStage: null, canWrite: false };
  if (nextStage !== 'qualified' &&
      (!lead.consentToContact || !isValidConsentReference(consentReference, lead))) {
    return { status: 'blocked', reason: 'CONSENT_EVIDENCE_REQUIRED', nextStage, canWrite: false };
  }
  return { status: 'review_required', reason: 'SERVER_AUTHORIZATION_REQUIRED', nextStage, canWrite: false };
}
