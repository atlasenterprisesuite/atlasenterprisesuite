import { describe, expect, it } from 'vitest';
import {
  previewNextGrowthLeadStep,
  type GrowthConsentReference,
  type GrowthLead,
} from '../../packages/growth/leadQualification';

const base: GrowthLead = {
  tenantId: 'org-1',
  leadId: 'lead-1',
  stage: 'new',
  verifiedTenantAccess: true,
  consentToContact: true,
};
const consent: GrowthConsentReference = {
  referenceId: 'consent-1',
  tenantId: 'org-1',
  leadId: 'lead-1',
  purpose: 'contact',
  status: 'granted',
  recordedAt: '2026-12-09T12:00:00Z',
};

describe('Growth Engine F1 — read-only next step preview (P0 fail closed)', () => {
  it('shows next qualification step as a server-side review, never a grant', () => {
    expect(previewNextGrowthLeadStep(base, 'org-1')).toEqual({
      status: 'review_required',
      reason: 'SERVER_AUTHORIZATION_REQUIRED',
      nextStage: 'qualified',
      canWrite: false,
    });
  });

  it('shows enrollment and customer steps only with structurally matched consent reference', () => {
    for (const [stage, nextStage] of [
      ['qualified', 'enrolled'],
      ['enrolled', 'customer'],
    ] as const) {
      expect(previewNextGrowthLeadStep({ ...base, stage }, 'org-1', consent)).toEqual({
        status: 'review_required',
        reason: 'SERVER_AUTHORIZATION_REQUIRED',
        nextStage,
        canWrite: false,
      });
    }
  });

  it('marks completed journey as a no-write terminal state', () => {
    expect(previewNextGrowthLeadStep({ ...base, stage: 'customer' }, 'org-1')).toEqual({
      status: 'complete',
      reason: 'NO_NEXT_STAGE',
      nextStage: null,
      canWrite: false,
    });
  });

  it('blocks cross-tenant and revoked placeholder access', () => {
    for (const [lead, actor] of [
      [base, 'org-2'],
      [{ ...base, verifiedTenantAccess: false }, 'org-1'],
    ] as const) {
      expect(previewNextGrowthLeadStep(lead, actor)).toEqual({
        status: 'blocked',
        reason: 'ACCESS_DENIED',
        nextStage: null,
        canWrite: false,
      });
    }
  });

  it('requires consent and evidence before enrollment even if boolean is true', () => {
    for (const [lead, evidence] of [
      [{ ...base, stage: 'qualified' as const }, undefined],
      [{ ...base, stage: 'qualified' as const, consentToContact: false }, consent],
      [{ ...base, stage: 'qualified' as const }, { ...consent, tenantId: 'org-2' }],
      [{ ...base, stage: 'qualified' as const }, { ...consent, leadId: 'lead-other' }],
      [{ ...base, stage: 'qualified' as const }, { ...consent, status: 'revoked' }],
      [{ ...base, stage: 'qualified' as const }, { ...consent, purpose: 'analytics' }],
      [{ ...base, stage: 'qualified' as const }, { ...consent, recordedAt: 'not-a-date' }],
      [{ ...base, stage: 'qualified' as const }, { ...consent, referenceId: ' ' }],
    ] as const) {
      expect(previewNextGrowthLeadStep(lead, 'org-1', evidence)).toEqual({
        status: 'blocked',
        reason: 'CONSENT_EVIDENCE_REQUIRED',
        nextStage: 'enrolled',
        canWrite: false,
      });
    }
  });

  it('rejects malformed stages, boolean flags and actor input', () => {
    const invalidCases = [
      [{ ...base, stage: 'hacked' as GrowthLead['stage'] }, 'org-1'],
      [{ ...base, consentToContact: 'true' as unknown as boolean }, 'org-1'],
      [base, ''],
    ] as const;
    for (const [lead, actor] of invalidCases) {
      expect(previewNextGrowthLeadStep(lead, actor)).toEqual({
        status: 'blocked',
        reason: 'INVALID_INPUT',
        nextStage: null,
        canWrite: false,
      });
    }
  });
});
