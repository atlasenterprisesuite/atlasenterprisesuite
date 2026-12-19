import {
  hasAuthenticatedEvidence,
  type AuthenticatedEvidence,
  type EvidenceFreshnessPolicy
} from '../../core/src/evidence';

export type AtlasExecutionEvidenceRecord = {
  kind: string;
  reference: string;
  verified: boolean;
  authenticated?: boolean;
  authoritative?: boolean;
  source?: string;
  observedAt?: string;
};

export type AtlasControlPlaneEvidenceInput = {
  requiredKinds: readonly string[];
  evidence: readonly AtlasExecutionEvidenceRecord[];
  auditEventIds: readonly string[];
  nowMs?: number;
  maxAgeMs?: number;
};

function nonEmpty(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function bridgeExecutionEvidence(
  record: AtlasExecutionEvidenceRecord,
  policy: EvidenceFreshnessPolicy = {}
): AuthenticatedEvidence {
  const kind = String(record.kind ?? '').trim() || 'unknown';
  if (record.verified !== true) throw new Error(`execution_evidence_unverified:${kind}`);

  const evidence: AuthenticatedEvidence = {
    authenticated: record.authenticated === true,
    authoritative: record.authoritative === true,
    source: String(record.source ?? '').trim(),
    reference: String(record.reference ?? '').trim(),
    observedAt: String(record.observedAt ?? '').trim()
  };

  if (!hasAuthenticatedEvidence(evidence, policy)) {
    throw new Error(`authenticated_execution_evidence_required:${kind}`);
  }

  return evidence;
}

export function requireControlPlaneEvidence(
  input: AtlasControlPlaneEvidenceInput
): AuthenticatedEvidence[] {
  if (!input.auditEventIds.length || input.auditEventIds.some((id) => !nonEmpty(id))) {
    throw new Error('control_plane_audit_required');
  }

  const policy: EvidenceFreshnessPolicy = {
    ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
    ...(input.maxAgeMs !== undefined ? { maxAgeMs: input.maxAgeMs } : {})
  };

  return input.requiredKinds.map((kind) => {
    const record = input.evidence.find((candidate) => candidate.kind === kind);
    if (!record) throw new Error(`control_plane_evidence_missing:${kind}`);
    return bridgeExecutionEvidence(record, policy);
  });
}

// Server-resolved, aggregate-only diagnostics. It is not an authorization,
// an incident attribution, or proof that a repair/deployment succeeded.
export type ConnectedLogsDiagnosticInput = {
  sha: string;
  expectedSha: string;
  projectRef: string;
  expectedProjectRef: string;
  windowStart: string;
  windowEnd: string;
  requestGroups: number;
  multiServiceGroups: number;
  provenance: AtlasExecutionEvidenceRecord;
  nowMs: number;
};

export function connectedLogsEvidence(input: ConnectedLogsDiagnosticInput): {
  bundle: import('../../core/src/evidence').EvidenceBundle;
  repairAction: 'observe-only' | 'diagnose-only';
  additionalCostAllowed: false;
} {
  const hour = 60 * 60 * 1000;
  const start = Date.parse(input.windowStart);
  const end = Date.parse(input.windowEnd);
  if (!/^[a-f0-9]{40}$/.test(input.sha) || input.sha !== input.expectedSha ||
      !/^[a-z0-9]{20}$/.test(input.projectRef) || input.projectRef !== input.expectedProjectRef) {
    throw new Error('connected_logs_scope_mismatch');
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(input.nowMs) ||
      end <= start || end - start > 24 * hour || end > input.nowMs || input.nowMs - end > hour) {
    throw new Error('connected_logs_window_invalid');
  }
  if (!Number.isSafeInteger(input.requestGroups) || !Number.isSafeInteger(input.multiServiceGroups) ||
      input.multiServiceGroups < 0 || input.requestGroups < input.multiServiceGroups) {
    throw new Error('connected_logs_counts_invalid');
  }
  if (input.provenance.kind !== 'supabase-connected-logs' ||
      input.provenance.source !== 'supabase:query-logs' ||
      !/^sha256:[a-f0-9]{64}$/.test(input.provenance.reference)) {
    throw new Error('connected_logs_provenance_invalid');
  }
  const evidence = bridgeExecutionEvidence(input.provenance, {
    nowMs: input.nowMs, maxAgeMs: hour, futureToleranceMs: 0
  });
  if (Date.parse(evidence.observedAt) < end) throw new Error('connected_logs_observation_before_window');
  const correlated = input.multiServiceGroups > 0;
  return {
    bundle: {
      version: 1, subject: 'supabase-connected-logs:' + input.projectRef + ':' + input.sha,
      environment: 'diagnostic', mode: 'fail-closed',
      generatedAt: new Date(input.nowMs).toISOString(),
      checks: [
        { id: 'connected-logs-correlation', priority: 'P1', status: correlated ? 'pass' : 'unverified',
          observedAt: evidence.observedAt, source: evidence.source, reference: evidence.reference,
          detail: 'request_groups=' + input.requestGroups + '; multi_service_groups=' + input.multiServiceGroups },
        { id: 'repair-and-exact-sha-production-certification', priority: 'P0', status: 'unverified',
          observedAt: evidence.observedAt, detail: 'Correlation alone cannot authorize repairs or certify production.' }
      ]
    },
    repairAction: correlated ? 'diagnose-only' : 'observe-only',
    additionalCostAllowed: false
  };
}
