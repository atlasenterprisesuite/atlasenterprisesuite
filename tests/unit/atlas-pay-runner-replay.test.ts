import { describe, expect, it } from 'vitest';
import { deriveTransactionTruth, type AtlasTransactionEvidence, type AtlasTransactionScope } from '../../packages/pay/src';

const scope: AtlasTransactionScope = {
  organizationId: 'synthetic-org', accountId: 'synthetic-account',
  providerId: 'synthetic-provider', transactionReference: 'synthetic-replay'
};
const authorization: AtlasTransactionEvidence = {
  ...scope, eventId: 'synthetic-auth', kind: 'authorization',
  amountMinor: 100n, currency: 'USD', observedAt: '2026-01-01T00:00:00Z',
  verifiedByServer: true
};
const release: AtlasTransactionEvidence = {
  ...authorization, eventId: 'synthetic-release', kind: 'release',
  observedAt: '2026-01-01T00:01:00Z'
};

describe('RUN 001 synthetic transaction replay contract', () => {
  it('preserves the projection across reordered and repeated evidence', () => {
    const expected = deriveTransactionTruth(scope, [authorization, release]);
    expect(expected.status).toBe('released');
    expect(deriveTransactionTruth(scope, [release, authorization, release, authorization])).toEqual(expected);
  });
  it('rejects a conflicting replay', () => {
    expect(deriveTransactionTruth(scope, [authorization, {...authorization, amountMinor: 101n}]))
      .toMatchObject({status: 'conflict', reason: 'CONFLICTING_EVENT_ID'});
  });
  it('ignores unverified and cross-tenant replay evidence', () => {
    expect(deriveTransactionTruth(scope, [authorization, {...release, verifiedByServer: false},
      {...release, organizationId: 'synthetic-other'}]))
      .toEqual(deriveTransactionTruth(scope, [authorization]));
  });
});
