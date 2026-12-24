/**
 * Where the app reads a wallet's Binance verification token (BABT): BNB Smart
 * Chain mainnet, in every build. The proof's verifier is on another chain
 * (CIRCUIT_NETWORKS); this is only where the token lives.
 *
 * Four jobs, because public endpoints differ in what they answer (measured
 * 2026-12-24, no key on any of them):
 *   state    the latest state (balanceOf, tokenIdOf) and transactions by hash
 *   history  the state at an old block
 *   logs     one block's event logs
 * Each list is tried in order or together; replacing an endpoint is a change
 * here and nowhere else.
 */
export interface HoldingSources {
  /** The chain every endpoint must answer for. */
  chainId: number;
  /** The token contract. */
  token: string;
  /** A block before the first token was minted. */
  firstBlock: number;
  state: readonly string[];
  history: readonly string[];
  logs: readonly string[];
}

export const BNB_CHAIN_ID = 56;

/** The token contract the circuit pins (circuits binance-libs/src/babt.nr). */
export const BABT_CONTRACT = '0x2B09d47D550061f995A3b5C6F0Fd58005215D7c8';

/**
 * The token chain's block explorer, as opened in the in-app browser. Not
 * bscscan.com: its "verify you are human" page never finishes in a WebView
 * (checked 2026-12-24; the same address opens in Safari).
 */
export const TOKEN_EXPLORER = 'https://bsctrace.com';

export const HOLDING_SOURCES: HoldingSources = Object.freeze({
  chainId: BNB_CHAIN_ID,
  token: BABT_CONTRACT,
  firstBlock: 20_000_000,
  state: Object.freeze([
    'https://bsc-dataseed.bnbchain.org',
    'https://bsc-mainnet.public.blastapi.io',
    'https://56.rpc.thirdweb.com',
  ]),
  history: Object.freeze([
    'https://bnb-mainnet.g.alchemy.com/public',
    'https://bsc-mainnet.public.blastapi.io',
    'https://56.rpc.thirdweb.com',
  ]),
  logs: Object.freeze([
    'https://bsc.api.pocket.network',
    'https://56.rpc.thirdweb.com',
    'https://1rpc.io/bnb',
    'https://bsc.blockrazor.xyz',
  ]),
});
