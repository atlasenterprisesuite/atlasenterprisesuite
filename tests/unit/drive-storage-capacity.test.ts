import { describe, expect, it } from 'vitest';
import { planStorage } from '../../packages/core/src/driveStorageCapacity';

const scope = { tenantId: 'a', organizationId: 'a' };
const actor = { scope, permissions: ['integrations.write'] as const };
const provider = { id: 'local', scope, verified: true, quotaBytes: 100, usedBytes: 20, reservedBytes: 10, zeroCostVerified: true };
describe('Drive capacity planning (no allocation side effects)', () => {
  it('selects verified capacity', () => {
    expect(planStorage([provider], scope, 70, actor)).toBe('local');
  });
  it('rejects exhausted quota', () => {
    expect(planStorage([provider], scope, 71, actor)).toBeNull();
  });
  it('rejects unverified providers and costs', () => {
    expect(planStorage([{ ...provider, verified: false }], scope, 1, actor)).toBeNull();
    expect(planStorage([{ ...provider, zeroCostVerified: false }], scope, 1, actor)).toBeNull();
  });
  it('rejects foreign scope and missing authorization', () => {
    expect(planStorage([{ ...provider, scope: { ...scope, organizationId: 'b' } }], scope, 1, actor)).toBeNull();
    expect(planStorage([provider], scope, 1)).toBeNull();
  });
  it('rejects invalid byte counts', () => {
    for (const bytes of [0, -1, NaN, Infinity, 1.5]) expect(planStorage([provider], scope, bytes, actor)).toBeNull();
  });
});
