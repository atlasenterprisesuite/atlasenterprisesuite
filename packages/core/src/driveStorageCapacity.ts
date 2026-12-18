import { authorize, type AuthorizationContext } from './permissions';
import type { TenantScope } from './scope';

export type StorageProviderSnapshot = {
  id: string;
  scope: TenantScope;
  verified: boolean;
  quotaBytes: number;
  usedBytes: number;
  reservedBytes: number;
  zeroCostVerified: boolean;
};

const validBytes = (n: number) => Number.isSafeInteger(n) && n >= 0;
const validScope = (s: TenantScope) => Boolean(s?.tenantId?.trim() && s?.organizationId?.trim());

/** Pure planning only. Actor and snapshots must originate from trusted server
 * adapters. This is not a reservation, billing guarantee or upload authorization.
 */
export function planStorage(
  providers: readonly StorageProviderSnapshot[],
  scope: TenantScope,
  bytes: number,
  actor?: AuthorizationContext | null
): string | null {
  if (!actor || !validScope(scope) || !validScope(actor.scope) ||
      !validBytes(bytes) || bytes === 0 ||
      !authorize(actor, { scope, permission: 'integrations.write' }).ok) return null;
  const seen = new Set<string>();
  for (const p of providers) {
    if (p.scope?.tenantId !== scope.tenantId || p.scope?.organizationId !== scope.organizationId) continue;
    if (!p.id?.trim() || seen.has(p.id)) return null;
    seen.add(p.id);
  }
  for (const p of providers) {
    if (p.scope?.tenantId !== scope.tenantId || p.scope?.organizationId !== scope.organizationId ||
        p.verified !== true || p.zeroCostVerified !== true ||
        !validBytes(p.quotaBytes) || !validBytes(p.usedBytes) || !validBytes(p.reservedBytes)) continue;
    const remaining = p.quotaBytes - p.usedBytes;
    if (remaining >= p.reservedBytes && remaining - p.reservedBytes >= bytes) return p.id;
  }
  return null;
}
