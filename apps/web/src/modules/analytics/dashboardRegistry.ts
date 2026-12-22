// Read-only projection of the existing organization analytics registry.
// No new identity, tables, permissions, provider credentials, or backend.
export type DashboardRegistrySource = {
  key: string;
  module: string;
  kind: 'internal' | 'external' | 'demo';
  state: 'verification_required' | 'verified' | 'degraded' | 'revoked' | 'contract_gated';
  verifiedAt: string | null;
  lastObservedAt: string | null;
};

export type DashboardRegistrySnapshot = {
  organizationId: string;
  loadedAt: string;
  sources: DashboardRegistrySource[];
};

export type DashboardRegistryDependencies = {
  getSession: () => string;
  getScope: () => Promise<{ organizationId: string; active: boolean }>;
  authorizedJson: (path: string, init: RequestInit) => Promise<unknown>;
};

const LIMIT = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATES = new Set<string>(['verification_required', 'verified', 'degraded', 'revoked', 'contract_gated']);
const KINDS = new Set<string>(['internal', 'external', 'demo']);

function validTimestamp(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)));
}

function parseSources(value: unknown, organizationId: string): DashboardRegistrySource[] {
  if (!Array.isArray(value)) throw new Error('invalid_registry_response');
  if (value.length > LIMIT) throw new Error('registry_limit_exceeded');

  const seen = new Set<string>();
  return value.map((row: unknown) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) throw new Error('invalid_registry_response');
    const source = row as Record<string, unknown>;
    const { org_id, source_key, module, source_kind, source_state, verified_at, last_observed_at } = source;
    if (
      org_id !== organizationId ||
      typeof source_key !== 'string' || !source_key.trim() || seen.has(source_key) ||
      typeof module !== 'string' || !module.trim() ||
      typeof source_kind !== 'string' || !KINDS.has(source_kind) ||
      typeof source_state !== 'string' || !STATES.has(source_state) ||
      !validTimestamp(verified_at) || !validTimestamp(last_observed_at) ||
      (source_state === 'verified' && (source_kind === 'demo' || verified_at === null))
    ) throw new Error('invalid_registry_response');

    seen.add(source_key);
    return {
      key: source_key,
      module,
      kind: source_kind as DashboardRegistrySource['kind'],
      state: source_state as DashboardRegistrySource['state'],
      verifiedAt: verified_at,
      lastObservedAt: last_observed_at
    };
  });
}

export async function loadDashboardRegistry(deps: DashboardRegistryDependencies, signal?: AbortSignal): Promise<DashboardRegistrySnapshot> {
  signal?.throwIfAborted();
  const session = deps.getSession();
  if (!session) throw new Error('identity_required');
  const verifySession = () => {
    signal?.throwIfAborted();
    if (deps.getSession() !== session) throw new Error('session_changed');
  };
  const scope = await deps.getScope();
  verifySession();
  if (!scope.active || !UUID.test(scope.organizationId)) throw new Error('active_organization_required');
  const organizationId = scope.organizationId;
  const verifyPermission = async () => {
    verifySession();
    const allowed = await deps.authorizedJson('/rest/v1/rpc/has_identity_permission', {
      method: 'POST',
      body: JSON.stringify({ o: organizationId, p: 'analytics.read' }),
      signal,
      cache: 'no-store'
    });
    verifySession();
    if (allowed !== true) throw new Error('analytics_permission_required');
  };

  await verifyPermission();
  const query = new URLSearchParams({
    select: 'org_id,source_key,module,source_kind,source_state,verified_at,last_observed_at',
    org_id: 'eq.' + organizationId,
    order: 'source_key.asc',
    limit: String(LIMIT + 1)
  });
  const payload = await deps.authorizedJson('/rest/v1/analytics_source_registry?' + query.toString(), {
    method: 'GET',
    signal,
    cache: 'no-store'
  });
  verifySession();
  const sources = parseSources(payload, organizationId);

  // Revalidate on the way out; RLS remains the decisive backend boundary.
  const current = await deps.getScope();
  verifySession();
  if (!current.active || current.organizationId !== organizationId) throw new Error('organization_changed');
  await verifyPermission();

  return { organizationId, loadedAt: new Date().toISOString(), sources };
}
