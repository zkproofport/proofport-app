/**
 * The person said no in their wallet.
 *
 * A wallet signals that with a provider error code, not with words: 4001 is
 * EIP-1193's "User Rejected Request" (https://eips.ethereum.org/EIPS/eip-1193),
 * and 5000 is WalletConnect's "user rejected"
 * (https://specs.walletconnect.com/2.0/specs/clients/sign/error-codes). The
 * message text differs per wallet and is never matched.
 *
 * 5000 alone does not prove a person declined: a wallet also wraps its OWN
 * errors in it, with the real error as JSON in the message (2026-12-22:
 * `{code: 5000, message: '{"code":-32602,"message":"Invalid parameters: ..."}'}`,
 * shown to a person who had refused nothing). The inner code decides then.
 *
 * The proof hooks report failures as a step `detail` string, so a rejection is
 * re-thrown with this fixed prefix and the proof screen answers the relay
 * `cancelled` rather than `error` when it sees it.
 */
export const WALLET_REJECTED_PREFIX = 'Signature rejected in the wallet';

/**
 * The error a wallet wrapped as JSON in another error's message, or the error
 * itself when it wraps none.
 */
export function unwrapWalletError(error: unknown): unknown {
  const message = (error as {message?: unknown} | null | undefined)?.message;
  if (typeof message !== 'string' || !message.trim().startsWith('{')) return error;
  try {
    const inner = JSON.parse(message) as {code?: unknown; message?: unknown};
    return typeof inner.code === 'number' && typeof inner.message === 'string' ? inner : error;
  } catch {
    return error;
  }
}

const USER_REJECTED_CODES: ReadonlySet<number> = new Set([4001, 5000]);

export function isWalletRejection(error: unknown): boolean {
  const code = (unwrapWalletError(error) as {code?: unknown} | null | undefined)?.code;
  return typeof code === 'number' && USER_REJECTED_CODES.has(code);
}

export function rejectedInWallet(detail: unknown): boolean {
  return typeof detail === 'string' && detail.startsWith(WALLET_REJECTED_PREFIX);
}
