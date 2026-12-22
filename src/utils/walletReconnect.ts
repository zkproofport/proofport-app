/**
 * The wallet holds a session that cannot sign, and only a new one can.
 *
 * A wallet that adds a network at an app's request may record the new chain
 * without giving the app's session an account on it. Every signature asked for
 * on that chain is then refused before the person sees anything. On 2026-12-22
 * a Galaxy A23 answered `-32602 Invalid parameters: must provide an Ethereum
 * address.` three times over one session; disconnecting and connecting again
 * was the only thing that helped, because a new session is granted its account
 * on every chain the wallet knows.
 *
 * Nobody declined anything, so this is neither a rejection nor an answer to a
 * dApp's request: the proof screen shows E4005, drops the session, opens the
 * wallet picker and starts again when a wallet connects.
 */
import type {ErrorCode} from '../constants/errorCodes';

export const WALLET_RECONNECT_CODE = 'E4005' satisfies ErrorCode;

export class WalletReconnectNeededError extends Error {
  readonly code = WALLET_RECONNECT_CODE;
  constructor(message: string) {
    super(message);
    this.name = 'WalletReconnectNeededError';
  }
}

/** JSON-RPC "invalid params"; about the account only with the text below. */
const INVALID_PARAMS = -32602;
/** EIP-1193 "Unauthorized": the account or method is not granted to this app. */
const UNAUTHORIZED = 4100;

/** Whether a wallet's refusal says this session has no account to sign with. */
export function sessionHasNoAccount(code: number | string | undefined, message: string): boolean {
  if (code === UNAUTHORIZED) return true;
  return code === INVALID_PARAMS && /must provide an ethereum address/i.test(message);
}
