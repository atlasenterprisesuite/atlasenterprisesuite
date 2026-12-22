import { describe, expect, it } from 'vitest';
import { quotePayout, AtlasPayError } from '../../packages/pay/src';

describe('ATLAS CASH 777 — fictional quote regression', () => {
  it('T003: preserves exact minor units', () => {
    expect(quotePayout(10000n, 170n, 0n)).toEqual({
      amountMinor: 10000n, providerFeeMinor: 170n,
      atlasFeeMinor: 0n, netMinor: 9830n
    });
  });
  it.each([0n, -100n])('rejects invalid amount %s', amount => {
    expect(() => quotePayout(amount, 0n, 0n)).toThrow(AtlasPayError);
  });
  it.each([100n, 101n])('rejects nonpositive net with fee %s', fee => {
    expect(() => quotePayout(100n, fee, 0n)).toThrow(AtlasPayError);
  });
  it('rejects negative provider and platform fees independently', () => {
    expect(() => quotePayout(10000n, -1n, 0n)).toThrow(AtlasPayError);
    expect(() => quotePayout(10000n, 0n, -1n)).toThrow(AtlasPayError);
  });
  it('preserves precision above Number.MAX_SAFE_INTEGER', () => {
    expect(quotePayout(9007199254740993n, 1n, 1n).netMinor)
      .toBe(9007199254740991n);
  });
});
