import { quotePayout, AtlasPayError } from './index';

// Pure educational simulation; never a balance evidence source or accounting ledger.
type Transfer = Readonly<{ idempotencyKey: string; amountMinor: bigint; feeMinor: bigint; netMinor: bigint }>;
export type SandboxWallet = Readonly<{
  environment: 'sandbox'; fictional: true; organizationId: string;
  balanceMinor: bigint; transfers: readonly Transfer[];
}>;
type Request = Readonly<{
  environment: 'sandbox' | 'production'; organizationId: string;
  idempotencyKey: string; amountMinor: bigint; feeMinor: bigint;
}>;
export function createSandboxWallet(organizationId: string, balanceMinor: bigint): SandboxWallet {
  if (!organizationId.trim() || typeof balanceMinor !== 'bigint' || balanceMinor < 0n)
    throw new AtlasPayError('SANDBOX_INVALID_INITIAL_STATE');
  return Object.freeze({ environment: 'sandbox', fictional: true, organizationId, balanceMinor, transfers: Object.freeze([]) });
}
export function simulateSandboxTransfer(wallet: SandboxWallet, request: Request): SandboxWallet {
  if (wallet.environment !== 'sandbox' || wallet.fictional !== true || request.environment !== 'sandbox' ||
      wallet.organizationId !== request.organizationId || !request.idempotencyKey.trim())
    throw new AtlasPayError('SANDBOX_SCOPE_DENIED');
  if (typeof request.amountMinor !== 'bigint' || typeof request.feeMinor !== 'bigint')
    throw new AtlasPayError('SANDBOX_INVALID_AMOUNT');
  const quote = quotePayout(request.amountMinor, request.feeMinor, 0n);
  const previous = wallet.transfers.find(t => t.idempotencyKey === request.idempotencyKey);
  if (previous) {
    if (previous.amountMinor !== request.amountMinor || previous.feeMinor !== request.feeMinor)
      throw new AtlasPayError('SANDBOX_IDEMPOTENCY_CONFLICT');
    return wallet;
  }
  if (wallet.balanceMinor < quote.amountMinor) throw new AtlasPayError('SANDBOX_INSUFFICIENT_FUNDS');
  const transfer = Object.freeze({ idempotencyKey: request.idempotencyKey, amountMinor: quote.amountMinor, feeMinor: request.feeMinor, netMinor: quote.netMinor });
  return Object.freeze({ ...wallet, balanceMinor: wallet.balanceMinor - quote.amountMinor, transfers: Object.freeze([...wallet.transfers, transfer]) });
}
