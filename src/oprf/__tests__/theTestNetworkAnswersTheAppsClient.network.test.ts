/**
 * OPT-IN (network): the app's own flow (src/oprf/flow.ts, transport.ts over
 * the runtime's WebSocket, the staging rows of src/oprf/config.ts) against
 * the public OPRF test network (dojang_playground) and TACEO's staging
 * network (the other four circuits). Run with:
 *
 *   OPRF_NETWORK_TEST=1 npx jest src/oprf/__tests__/theTestNetworkAnswersTheAppsClient.network.test.ts
 *
 * Skipped otherwise, so the default suite stays offline. What it proves: the
 * nodes accept the app's CBOR request (with the request-auth fields beside the
 * API key), answer both rounds, the app's Shamir combination verifies, and the
 * key is the one pinned for staging. What it does not: that a node checks the
 * request proof -- the test network's `basic` module does not, so the proof
 * here is a placeholder of the right length and public inputs (the real one is
 * proved on the phone from circuits/oprf-request-auth).
 *
 * The staging network DOES check the request proof, and jest cannot produce a
 * real one (it is proved by the native prover on the phone). So for each of
 * the four circuits this sends the app's real request -- its six-key auth map,
 * the proof type core names, a real wallet signature -- with that placeholder
 * proof, and expects every node to refuse it with 4506 ("request proof does
 * not verify", E3012). That code is reached only after the node has parsed
 * the map and recognised the proof type (an unknown proof type or a malformed
 * map is closed with 4002 instead; measured 2026-12-12), so it proves the
 * routing and the auth map, not the answer. An answer under each circuit's
 * pinned key needs a request proved on a device.
 */
import {ethers} from 'ethers';
import {webcrypto} from 'crypto';
import {obtainOprfInputs, oprfErrorCode} from '../flow';
import {runDistributedOprf, webSocketConnector} from '../transport';
import {TACEO_TESTNET_OPRF_KEY_HASH as TEST_NETWORK_OPRF_KEY_HASH} from '@zkproofport-app/core';
import {OPRF_TEST_NETWORK, OPRF_STAGING_NETWORK, oprfNetworkFor} from '../config';
import {expectedRequestAuthPublicInputs, REQUEST_AUTH_PROOF_BYTES} from '../requestAuth';
import {blindOprfQuery, oprfQuery, reduceOprfName} from '@zkproofport-app/core';

const run = process.env.OPRF_NETWORK_TEST === '1';
(run ? describe : describe.skip)('the public test network (OPRF_NETWORK_TEST=1)', () => {
  jest.setTimeout(120_000);
  const wallet = ethers.Wallet.createRandom();
  const names = {domainName: 'zkproofport.app', scopeName: `app-network-test 한국어 🔐 ${Date.now()}`};

  const flow = (signer = wallet) => {
    let lastBeta = '';
    return obtainOprfInputs(
      {circuit: 'dojang_playground', environment: 'staging', address: wallet.address, names},
      {
        signTypedData: async json => {
          const t = JSON.parse(json);
          const types = {...t.types};
          delete types.EIP712Domain;
          return signer._signTypedData(t.domain, types, t.message);
        },
        proveRequestAuth: async inputs => {
          lastBeta = inputs[inputs.length - 1];
          const q = oprfQuery({address: wallet.address, domain: reduceOprfName(names.domainName), scope: reduceOprfName(names.scopeName)});
          const a = blindOprfQuery(q, lastBeta);
          const digestBytes = inputs.slice(0, 32);
          const pub = [...digestBytes.map(b => '0x' + BigInt(b).toString(16).padStart(64, '0')),
            ...expectedRequestAuthPublicInputs({...names, deadline: 0}, a).slice(32)];
          return {proof: new Uint8Array(REQUEST_AUTH_PROOF_BYTES), publicInputs: pub};
        },
        connect: webSocketConnector((globalThis as unknown as {WebSocket: Parameters<typeof webSocketConnector>[0]}).WebSocket),
        nowSeconds: () => Math.floor(Date.now() / 1000),
        randomBytes: n => webcrypto.getRandomValues(new Uint8Array(n)),
        log: m => console.log(m),
      },
    );
  };

  it('answers the app\'s request under the key pinned for dojang_playground in staging, and the same wallet gets the same nullifier twice', async () => {
    const a = await flow();
    const b = await flow();
    expect(a.oprf_key_hash).toBe(TEST_NETWORK_OPRF_KEY_HASH);
    expect(a.nullifier).toBe(b.nullifier);
    expect(a.oprf_beta).not.toBe(b.oprf_beta);
    console.log(`[network] nullifier ${a.nullifier} for a random wallet, key hash ${a.oprf_key_hash}`);
  });

  it('refuses a wrong API key with every node\'s auth code (E3012)', async () => {
    const q = oprfQuery({address: wallet.address, domain: reduceOprfName(names.domainName), scope: reduceOprfName(names.scopeName)});
    const a = blindOprfQuery(q, '0x' + '01'.padStart(64, '0'));
    let code: string | undefined;
    try {
      await runDistributedOprf({
        nodes: OPRF_TEST_NETWORK.nodes, threshold: OPRF_TEST_NETWORK.threshold, module: OPRF_TEST_NETWORK.module,
        clientVersion: OPRF_TEST_NETWORK.clientVersion, requestId: '6f1d3c2a-8b47-4e0f-9a51-0c2d7e9b4f10',
        blindedQuery: {x: BigInt(a.x), y: BigInt(a.y)}, auth: {api_key: 'not-a-key'},
        connect: webSocketConnector((globalThis as unknown as {WebSocket: Parameters<typeof webSocketConnector>[0]}).WebSocket),
        roundTimeoutMs: OPRF_TEST_NETWORK.roundTimeoutMs,
      });
    } catch (e) {
      code = oprfErrorCode(e);
      console.log(`[network] ${String(e)}`);
    }
    expect(code).toBe('E3012');
  });
});

/** The app's flow for `circuit` in staging, with a placeholder request proof of the right length and public inputs. */
function placeholderProofFlow(circuit: string, wallet: ethers.Wallet, names: {domainName: string; scopeName: string}, log: string[]) {
  return obtainOprfInputs(
    {circuit, environment: 'staging', address: wallet.address, names},
    {
      signTypedData: async json => {
        const t = JSON.parse(json);
        const types = {...t.types};
        delete types.EIP712Domain;
        return wallet._signTypedData(t.domain, types, t.message);
      },
      proveRequestAuth: async inputs => {
        const q = oprfQuery({address: wallet.address, domain: reduceOprfName(names.domainName), scope: reduceOprfName(names.scopeName)});
        const a = blindOprfQuery(q, inputs[inputs.length - 1]);
        const digestBytes = inputs.slice(0, 32);
        const pub = [...digestBytes.map(b => '0x' + BigInt(b).toString(16).padStart(64, '0')),
          ...expectedRequestAuthPublicInputs({...names, deadline: 0}, a).slice(32)];
        return {proof: new Uint8Array(REQUEST_AUTH_PROOF_BYTES), publicInputs: pub};
      },
      connect: webSocketConnector((globalThis as unknown as {WebSocket: Parameters<typeof webSocketConnector>[0]}).WebSocket),
      nowSeconds: () => Math.floor(Date.now() / 1000),
      randomBytes: n => webcrypto.getRandomValues(new Uint8Array(n)),
      log: m => { log.push(m); console.log(m); },
    },
  );
}

(run ? describe : describe.skip)('the staging network (OPRF_NETWORK_TEST=1)', () => {
  jest.setTimeout(120_000);
  const names = {domainName: 'zkproofport.app', scopeName: `app-staging-network-test ${Date.now()}`};

  it.each(['coinbase_attestation', 'coinbase_country_attestation', 'giwa_attestation', 'human_passport_score'])(
    '%s: the nodes parse the app\'s auth map and proof type, and refuse the placeholder request proof with 4506 (E3012)',
    async circuit => {
      expect(oprfNetworkFor('staging', circuit)).toBe(OPRF_STAGING_NETWORK);
      const log: string[] = [];
      let err: unknown;
      try {
        await placeholderProofFlow(circuit, ethers.Wallet.createRandom(), names, log);
      } catch (e) {
        err = e;
        console.log(`[network] ${circuit}: ${String(e)}`);
      }
      expect(oprfErrorCode(err)).toBe('E3012');
      expect(String(err)).toMatch(/4506/);
      expect(String(err)).not.toMatch(/4002/);
    },
  );
});
