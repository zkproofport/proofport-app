/**
 * Reading the Binance token and finding its mint, against a chain in memory
 * served by endpoints that can each fail in their own way. Every address is
 * derived from a public string.
 */
import {ethers} from 'ethers';
import {askInTurn, ChainRpcError, firstAnswer, rpcOnce} from '../chainRpc';
import {HOLDING_REFUSAL_CODE, requireTokenHolding} from '../tokenHolding';
import {findMintBlock, findMintTransaction, MINT_EVENT_TOPIC, rebuildSignedTransaction} from '../binanceMintSearch';
import {ErrorCodes} from '../../constants/errorCodes';
import {HOLDING_SOURCES, type HoldingSources} from '../../config/holdingSources';

const operator = new ethers.Wallet(ethers.utils.id('binance chain test operator'));
const WALLET = ethers.utils.computeAddress(ethers.utils.id('binance chain test wallet'));
const TOKEN = HOLDING_SOURCES.token;
const HEAD = 141_000_000;
const MINT = 63_123_457;
const TOKEN_ID = ethers.utils.hexZeroPad('0x12d687', 32);
const word = (n: ethers.BigNumberish) => ethers.utils.hexZeroPad(ethers.utils.hexlify(n), 32);
const BALANCE_OF = ethers.utils.id('balanceOf(address)').slice(0, 10);

const SOURCES: HoldingSources = {
  chainId: 56, token: TOKEN, firstBlock: 20_000_000,
  state: ['https://s1.test', 'https://s2.test'],
  history: ['https://h1.test', 'https://h2.test', 'https://h3.test'],
  logs: ['https://l1.test', 'https://l2.test'],
};

type Answer = {status?: number; body?: unknown; headers?: Record<string, string>; text?: string} | 'down';
type Rpc = {method: string; params: any[]};

let tx: Record<string, unknown>;
let rawTx: string;
beforeAll(async () => {
  rawTx = await operator.signTransaction({
    nonce: 7, gasPrice: 5_000_000_000, gasLimit: 1_000_000, to: TOKEN, value: 0, chainId: 56,
    data: '0xeb31403f' + ethers.utils.hexZeroPad(WALLET, 32).slice(2),
  });
  tx = asRpc(rawTx);
});
function asRpc(raw: string): Record<string, unknown> {
  const t = ethers.utils.parseTransaction(raw);
  const q = (v: any) => ethers.utils.hexValue(v);
  return {
    type: q(t.type ?? 0), chainId: q(t.chainId), nonce: q(t.nonce), gas: q(t.gasLimit), to: t.to, value: q(t.value), input: t.data,
    r: ethers.utils.hexValue(t.r!), s: ethers.utils.hexValue(t.s!), v: q(t.v!), hash: t.hash,
    ...(t.type === 2
      ? {maxFeePerGas: q(t.maxFeePerGas!), maxPriorityFeePerGas: q(t.maxPriorityFeePerGas!), accessList: []}
      : {gasPrice: q(t.gasPrice!)}),
  };
}

const ok = (result: unknown): Answer => ({body: {jsonrpc: '2.0', id: 1, result}});
const fail = (code: number, message: string): Answer => ({body: {jsonrpc: '2.0', id: 1, error: {code, message}}});
const REVERT = fail(3, 'execution reverted: The wallet has not attested any SBT');

const mintLog = (o: object = {}) => ({
  address: TOKEN, topics: [MINT_EVENT_TOPIC, ethers.utils.hexZeroPad(WALLET, 32).toLowerCase(), TOKEN_ID], data: '0x', transactionHash: tx.hash, ...o,
});

/** The chain: the wallet holds TOKEN_ID from MINT on. */
function chain(o: {balance?: ethers.BigNumberish; heldFrom?: number; logs?: () => unknown[]; tx?: () => unknown; chainId?: number} = {}) {
  return ({method, params}: Rpc): Answer => {
    const heldFrom = o.heldFrom ?? MINT;
    switch (method) {
      case 'eth_chainId': return ok(ethers.utils.hexValue(o.chainId ?? 56));
      case 'eth_blockNumber': return ok(ethers.utils.hexValue(HEAD));
      case 'eth_call': {
        if (params[0].to !== TOKEN) return fail(-32000, 'wrong contract');
        const held = Number(params[1]) >= heldFrom;
        if (params[0].data.startsWith(BALANCE_OF)) return ok(word(o.balance ?? 1));
        return held ? ok(TOKEN_ID) : REVERT;
      }
      case 'eth_getLogs': return ok(Number(params[0].fromBlock) === heldFrom ? (o.logs ?? (() => [mintLog()]))() : []);
      case 'eth_getTransactionByHash': return ok((o.tx ?? (() => tx))());
      default: throw new Error(`unexpected ${method}`);
    }
  };
}

function deps(answer: (rpc: Rpc) => Answer, per: Record<string, (rpc: Rpc, nth: number) => Answer | undefined> = {}) {
  const asked: Array<{url: string; method: string; params: any[]}> = [];
  const slept: number[] = [];
  const count: Record<string, number> = {};
  const lines: string[] = [];
  return {
    asked, slept, lines,
    sources: SOURCES,
    log: (m: string) => { lines.push(m); },
    sleep: async (ms: number) => { slept.push(ms); },
    fetchImpl: (async (url: string, init: {body: string}) => {
      const rpc = JSON.parse(init.body) as Rpc;
      asked.push({url, method: rpc.method, params: rpc.params});
      count[url] = (count[url] ?? 0) + 1;
      const a = per[url]?.(rpc, count[url]) ?? answer(rpc);
      if (a === 'down') throw new TypeError('Network request failed');
      return {
        ok: (a.status ?? 200) < 400, status: a.status ?? 200, headers: {get: (k: string) => a.headers?.[k.toLowerCase()] ?? null},
        json: async () => { if (a.text !== undefined) throw new SyntaxError(a.text); return a.body; },
      };
    }) as unknown as typeof fetch,
  };
}

describe('does the wallet hold one', () => {
  it('reads balance and token id at one block on one endpoint', async () => {
    const d = deps(chain());
    await expect(requireTokenHolding(WALLET, d)).resolves.toEqual({block: HEAD, tokenId: TOKEN_ID});
    const calls = d.asked.filter(a => a.method === 'eth_call');
    expect(calls.map(c => c.params[1])).toEqual([ethers.utils.hexValue(HEAD), ethers.utils.hexValue(HEAD)]);
    expect(new Set(d.asked.map(a => a.url)).size).toBe(1);
  });
  it('never minted, revoked and burned all read as balance 0: E2027, and tokenIdOf is not asked', async () => {
    const d = deps(chain({balance: 0}));
    await expect(requireTokenHolding(WALLET, d)).rejects.toMatchObject({kind: 'not_held', code: 'E2027'});
    expect(d.asked.filter(a => a.method === 'eth_call')).toHaveLength(1);
  });
  it.each([2, ethers.constants.MaxUint256])('a balance of %s is not "holds one": E2028', async balance => {
    await expect(requireTokenHolding(WALLET, deps(chain({balance})))).rejects.toMatchObject({kind: 'balance_not_one', code: 'E2028'});
  });
  it('balance 1 with a reverting tokenIdOf is a failed read (E3002), not an answer', async () => {
    await expect(requireTokenHolding(WALLET, deps(chain({heldFrom: HEAD + 1})))).rejects.toMatchObject({kind: 'lookup', code: 'E3002'});
  });
  it('an endpoint on another chain is passed over; when all are, E3002', async () => {
    const wrong = (r: Rpc) => (r.method === 'eth_chainId' ? ok('0x61') : undefined);
    await expect(requireTokenHolding(WALLET, deps(chain(), {'https://s1.test': wrong}))).resolves.toMatchObject({tokenId: TOKEN_ID});
    await expect(requireTokenHolding(WALLET, deps(chain({chainId: 97})))).rejects.toMatchObject({code: 'E3002'});
  });
  it.each<[string, Answer]>([
    ['the network is down', 'down'], ['HTTP 500 with HTML', {status: 500, text: '<html>'}], ['HTTP 429', {status: 429, body: {}}],
    ['an empty result', ok('0x')], ['no result field', {body: {jsonrpc: '2.0', id: 1}}], ['null', {body: null}], ['a rate limit in a 200', fail(-32005, 'limit exceeded')],
  ])('%s everywhere is E3002, never "you hold none"', async (_n, answer) => {
    await expect(requireTokenHolding(WALLET, deps(() => answer))).rejects.toMatchObject({kind: 'lookup', code: 'E3002'});
  });
  it.each(['', '0x1234', 'vitalik.eth', '0x' + '11'.repeat(21), '%_\\', '한글🙂'])('refuses %p as a wallet before asking anyone', async wallet => {
    const d = deps(chain());
    await expect(requireTokenHolding(wallet, d)).rejects.toThrow(/Not a wallet address/);
    expect(d.asked).toEqual([]);
  });
});

describe('backing off', () => {
  it.each([429, 503, 529])('HTTP %d moves to the next endpoint at once', async status => {
    const d = deps(chain(), {'https://s1.test': () => ({status, body: {}})});
    await requireTokenHolding(WALLET, d);
    expect(d.slept).toEqual([]);
    expect(d.asked[1].url).toBe('https://s2.test');
  });
  it('waits longer after each full walk, then gives up', async () => {
    const d = deps(() => ({status: 429, body: {}}));
    await expect(askInTurn(SOURCES.state, u => rpcOnce(u, 'eth_blockNumber', [], d), d)).rejects.toMatchObject({kind: 'transport'});
    expect(d.slept).toEqual([400, 800, 1600]);
    expect(d.asked).toHaveLength(8);
  });
  it('honours Retry-After, up to five seconds', async () => {
    const d = deps(() => ({status: 503, body: {}, headers: {'retry-after': '3'}}));
    await expect(askInTurn(['https://s1.test'], u => rpcOnce(u, 'eth_blockNumber', [], d), d)).rejects.toBeInstanceOf(ChainRpcError);
    expect(d.slept).toEqual([3000, 3000, 3000]);
    const long = deps(() => ({status: 529, body: {}, headers: {'retry-after': '86400'}}));
    await expect(askInTurn(['https://s1.test'], u => rpcOnce(u, 'eth_blockNumber', [], long), long)).rejects.toBeInstanceOf(ChainRpcError);
    expect(long.slept).toEqual([5000, 5000, 5000]);
  });
  it('a revert is the contract\'s answer: thrown at once, not asked again', async () => {
    const d = deps(() => REVERT);
    await expect(askInTurn(SOURCES.state, u => rpcOnce(u, 'eth_call', [], d), d)).rejects.toMatchObject({kind: 'revert'});
    expect(d.asked).toHaveLength(1);
  });
  it('one slow or silent endpoint does not turn "none" into an answer', async () => {
    const d = deps(chain());
    await expect(firstAnswer(['a', 'b'], async u => { if (u === 'a') throw new ChainRpcError('transport', 'silent'); return null; }, d)).rejects.toBeInstanceOf(ChainRpcError);
    await expect(firstAnswer(['a', 'b'], async () => null, d)).resolves.toBeNull();
    await expect(firstAnswer(['a', 'b'], async u => (u === 'b' ? 'yes' : new Promise<null>(() => {})), d)).resolves.toBe('yes');
  });
  it('no endpoint configured is an error', async () => {
    await expect(askInTurn([], async () => 1)).rejects.toThrow(/No endpoint/);
    await expect(firstAnswer([], async () => 1)).rejects.toThrow(/No endpoint/);
  });
});

describe('finding the mint', () => {
  const holding = {block: HEAD, tokenId: TOKEN_ID};

  it.each([20_000_001, 20_000_002, MINT, HEAD - 1, HEAD])('finds block %d exactly', async heldFrom => {
    await expect(findMintBlock(WALLET, holding, SOURCES, deps(chain({heldFrom})))).resolves.toBe(heldFrom);
  });
  it('returns the signed transaction, whose hash is the event\'s', async () => {
    const d = deps(chain());
    const found = await findMintTransaction(WALLET, holding, d);
    expect(found).toEqual({rawTransaction: rawTx, txHash: tx.hash, block: MINT});
    // 121,000,000 blocks, three points a round.
    expect(d.asked.filter(a => a.method === 'eth_call').length).toBeLessThanOrEqual(14 * 3);
    const [log] = d.asked.filter(a => a.method === 'eth_getLogs');
    expect(log.params[0]).toMatchObject({fromBlock: ethers.utils.hexValue(MINT), toBlock: ethers.utils.hexValue(MINT)});
  });
  it('an earlier token of the same wallet (another id, since revoked) does not move the block', async () => {
    const base = chain();
    const d = deps(r => (r.method === 'eth_call' && Number(r.params[1]) < MINT && Number(r.params[1]) > 40_000_000 ? ok(word(5)) : base(r)));
    await expect(findMintBlock(WALLET, holding, SOURCES, d)).resolves.toBe(MINT);
  });
  it('one history endpoint down or rate limited is worked around', async () => {
    for (const bad of ['down', {status: 429, body: {}}, fail(-32000, 'missing trie node')] as Answer[]) {
      await expect(findMintBlock(WALLET, holding, SOURCES, deps(chain(), {'https://h1.test': () => bad}))).resolves.toBe(MINT);
    }
  });
  it('endpoints that disagree about the past are E3002, not a guess', async () => {
    const never = (r: Rpc) => (r.method === 'eth_call' ? REVERT : undefined);
    const always = (r: Rpc) => (r.method === 'eth_call' ? ok(TOKEN_ID) : undefined);
    await expect(findMintTransaction(WALLET, holding, deps(chain(), {'https://h1.test': always, 'https://h3.test': never}))).rejects.toMatchObject({code: 'E3002'});
  });
  it('a block with no matching event is "not found" (E2028); an ignored filter does not slip one in', async () => {
    const others = [
      mintLog({address: operator.address}),
      mintLog({topics: [MINT_EVENT_TOPIC, ethers.utils.hexZeroPad(operator.address, 32).toLowerCase(), TOKEN_ID]}),
      mintLog({topics: [MINT_EVENT_TOPIC, ethers.utils.hexZeroPad(WALLET, 32).toLowerCase(), word(9)]}),
      mintLog({topics: [ethers.utils.id('Transfer(address,address,uint256)'), ethers.utils.hexZeroPad(WALLET, 32).toLowerCase(), TOKEN_ID]}),
    ];
    for (const logs of [() => [], () => others]) {
      await expect(findMintTransaction(WALLET, holding, deps(chain({logs})))).rejects.toMatchObject({kind: 'mint_not_found', code: 'E2028'});
    }
  });
  it('one log endpoint empty and one silent is E3002; one answering is enough', async () => {
    const empty = (r: Rpc) => (r.method === 'eth_getLogs' ? ok([]) : undefined);
    const down = (r: Rpc) => (r.method === 'eth_getLogs' ? ('down' as const) : undefined);
    await expect(findMintTransaction(WALLET, holding, deps(chain(), {'https://l1.test': empty, 'https://l2.test': down}))).rejects.toMatchObject({code: 'E3002'});
    await expect(findMintTransaction(WALLET, holding, deps(chain(), {'https://l1.test': down}))).resolves.toMatchObject({block: MINT});
  });
  it('a transaction no endpoint has, or one with an altered field, is refused', async () => {
    await expect(findMintTransaction(WALLET, holding, deps(chain({tx: () => null})))).rejects.toMatchObject({kind: 'mint_not_found'});
    for (const altered of [{nonce: '0x8'}, {gasPrice: '0x1'}, {value: '0x1'}, {to: operator.address}, {r: '0x1'}, {type: '0x1'}, {gas: undefined}, {v: '0x1b'}]) {
      await expect(findMintTransaction(WALLET, holding, deps(chain({tx: () => ({...tx, ...altered})})))).rejects.toMatchObject({
        kind: 'mint_transaction_unusable', code: 'E2028',
      });
    }
  });
  it('a holding read before the token existed is refused', async () => {
    await expect(findMintBlock(WALLET, {block: 20_000_000, tokenId: TOKEN_ID}, SOURCES, deps(chain()))).rejects.toMatchObject({kind: 'mint_not_found'});
  });
  it('rebuilds a type 2 transaction too', async () => {
    const raw = await operator.signTransaction({type: 2, nonce: 0, maxFeePerGas: 5, maxPriorityFeePerGas: 1, gasLimit: 9, to: TOKEN, value: 0, data: '0x', chainId: 56});
    expect(rebuildSignedTransaction(asRpc(raw), ethers.utils.keccak256(raw))).toBe(raw);
  });
  it('the log names neither the wallet, the token nor the transaction', async () => {
    const d = deps(chain());
    await requireTokenHolding(WALLET, d);
    await findMintTransaction(WALLET, holding, d);
    const text = d.lines.join('\n').toLowerCase();
    for (const secret of [WALLET, TOKEN_ID, String(tx.hash), rawTx]) expect(text).not.toContain(secret.toLowerCase());
  });
});

it('every refusal has a code the modal knows', () => {
  for (const code of Object.values(HOLDING_REFUSAL_CODE)) expect(ErrorCodes).toHaveProperty(code);
});
it('the shipped sources are https, for BNB Smart Chain mainnet, with more than one endpoint per job', () => {
  expect(HOLDING_SOURCES.chainId).toBe(56);
  for (const list of [HOLDING_SOURCES.state, HOLDING_SOURCES.history, HOLDING_SOURCES.logs]) {
    expect(list.length).toBeGreaterThan(1);
    for (const url of list) expect(url).toMatch(/^https:\/\/[a-z0-9.-]+(\/[a-z]+)?$/);
  }
});
