import { describe, expect, it } from 'vitest';
import { createSandboxWallet, simulateSandboxTransfer } from '../../packages/pay/src/walletSandbox';

describe('fictional wallet only', () => {
  const request = { environment: 'sandbox' as const, organizationId: 'demo-a', idempotencyKey: 'demo-1', amountMinor: 10000n, feeMinor: 170n };
  it('T001 starts with explicit fictional balance', () => {
    expect(createSandboxWallet('demo-a', 125000n).balanceMinor).toBe(125000n);
  });
  it('T002 and T003 subtract gross and preserve net', () => {
    const next = simulateSandboxTransfer(createSandboxWallet('demo-a', 125000n), request);
    expect(next.balanceMinor).toBe(115000n);
    expect(next.transfers[0].netMinor).toBe(9830n);
  });
  it('T004 rejects insufficient fictional funds', () => {
    expect(() => simulateSandboxTransfer(createSandboxWallet('demo-a', 9999n), request)).toThrow();
  });
  it('T006 replays identical requests without another debit', () => {
    const next = simulateSandboxTransfer(createSandboxWallet('demo-a', 125000n), request);
    expect(simulateSandboxTransfer(next, request)).toBe(next);
    expect(() => simulateSandboxTransfer(next, {...request, amountMinor: 11000n})).toThrow();
  });
  it('T008 rejects mismatched scope in the pure model', () => {
    expect(() => simulateSandboxTransfer(createSandboxWallet('demo-b', 125000n), request)).toThrow();
  });
  it('T012 rejects production requests', () => {
    expect(() => simulateSandboxTransfer(createSandboxWallet('demo-a', 125000n), {...request, environment: 'production'})).toThrow();
  });
});
