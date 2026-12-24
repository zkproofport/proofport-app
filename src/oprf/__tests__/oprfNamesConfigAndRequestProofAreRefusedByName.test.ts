/**
 * Edge-case matrix rows for what the app refuses BEFORE the wallet or the
 * nodes are asked: the request's OPRF names (src/oprf/requestNames.ts), the
 * environment / circuit -> network / proof type / key-hash lookup
 * (src/oprf/config.ts over core's getPinnedOprfKeyHash and getOprfProofType),
 * the auth map each network is sent (src/oprf/flow.ts authFor), the deadline and typed data (installed core), points (off-curve, outside the subgroup,
 * identity), and the request-proof witness against the circuit's own
 * Prover.toml (circuits/oprf-request-auth, fixtures/request-auth-fixture.json).
 */
import {ethers} from 'ethers';
import {oprfNamesFor, IN_APP_OPRF_DOMAIN, OprfNameRefusedError, requesterDomainForDisplay} from '../requestNames';
import {
  OPRF_CIRCUIT_IDS, OPRF_ENVIRONMENT_OF, OPRF_NETWORKS, OPRF_STAGING_NETWORK, OPRF_TEST_NETWORK, OprfUnavailableError,
  oprfNetworkFor, oprfProofTypeFor, pinnedOprfKeyHash,
} from '../config';
import {
  OPRF_KEY_HASHES, OPRF_PUBLIC_INPUT_LAYOUTS, TACEO_STAGING_OPRF_KEYS, TACEO_TESTNET_OPRF_KEY_HASH as TEST_NETWORK_OPRF_KEY_HASH, readOprfPublicInputs,
  blindOprfQuery, finalizeOprf, oprfDeadlineError, oprfRequestTypedData, verifyOprfDlogEquality, unblindOprfResponse,
} from '@zkproofport-app/core';
import {GENERATOR, IDENTITY} from '../curve/babyjubjub';
import {P} from '../curve/field';
import {expectedRequestAuthPublicInputs, requestAuthInputs, checkRequestAuthProof, REQUEST_AUTH_PROOF_BYTES} from '../requestAuth';
import {authFor, oprfErrorCode} from '../flow';
import {oprfPrivateInputs, oprfPublicInputs, oprfScopeBytesOf} from '../circuitInputs';
import {vectorOprf} from './helpers/oprfFixture';
import fixture from './fixtures/request-auth-fixture.json';
import vectors from './fixtures/oprf-vectors.json';

const req = (inputs: unknown) => ({inputs});

describe('the OPRF names of a request', () => {
  it('takes the dApp\'s oprfDomain and scope exactly as sent', () => {
    expect(oprfNamesFor(req({oprfDomain: 'Vote.Example', scope: ' s '}))).toEqual({domainName: 'Vote.Example', scopeName: ' s '});
  });

  it.each([
    ['absent', {scope: 's'}, 'missing'],
    ['undefined', {scope: 's', oprfDomain: undefined}, 'missing'],
    ['null', {scope: 's', oprfDomain: null}, 'missing'],
    ['empty', {scope: 's', oprfDomain: ''}, 'empty'],
    ['a number', {scope: 's', oprfDomain: 7}, 'not-a-string'],
    ['an object', {scope: 's', oprfDomain: {host: 'x'}}, 'not-a-string'],
    ['a lone surrogate', {scope: 's', oprfDomain: 'a\ud800'}, 'not-utf8'],
    ['257 ASCII bytes', {scope: 's', oprfDomain: 'a'.repeat(257)}, 'too-long'],
    ['86 Hangul (258 bytes)', {scope: 's', oprfDomain: '가'.repeat(86)}, 'too-long'],
    ['65 four-byte emoji (260 bytes)', {scope: 's', oprfDomain: '🔐'.repeat(65)}, 'too-long'],
    ['NUL', {scope: 's', oprfDomain: 'a\u0000b'}, 'control-character'],
    ['a newline', {scope: 's', oprfDomain: 'a\nb'}, 'control-character'],
    ['a tab', {scope: 's', oprfDomain: '\t'}, 'control-character'],
    ['DEL', {scope: 's', oprfDomain: 'a\u007f'}, 'control-character'],
    ['NEL (U+0085)', {scope: 's', oprfDomain: 'a\u0085'}, 'control-character'],
    ['a right-to-left override', {scope: 's', oprfDomain: 'evil‮ppa.com'}, 'format-character'],
    ['a zero-width joiner emoji', {scope: 's', oprfDomain: '👩‍💻'}, 'format-character'],
    ['a soft hyphen', {scope: 's', oprfDomain: 'a­b'}, 'format-character'],
    ['a BOM', {scope: 's', oprfDomain: '﻿a'}, 'format-character'],
    ['a tag character (subdivision flag)', {scope: 's', oprfDomain: '🏴\u{E0067}\u{E0062}\u{E007F}'}, 'format-character'],
  ])('refuses a domain that is %s (E1010)', (_l, inputs, reason) => {
    let err: unknown;
    try { oprfNamesFor(req(inputs)); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(OprfNameRefusedError);
    expect((err as OprfNameRefusedError).reason).toBe(reason);
    expect((err as OprfNameRefusedError).field).toBe('oprfDomain');
    expect(oprfErrorCode(err)).toBe('E1010');
  });

  it.each([
    ['empty', ''], ['null', null], ['absent', undefined], ['257 bytes', 'x'.repeat(257)], ['a newline', 'a\nb'],
  ])('refuses a scope that is %s', (_l, scope) => {
    expect(() => oprfNamesFor(req({oprfDomain: 'd.example', scope}))).toThrow(OprfNameRefusedError);
  });

  it.each([
    ['256 ASCII bytes', 'a'.repeat(256)],
    ['85 Hangul (255 bytes)', '가'.repeat(85)],
    ['64 four-byte emoji (256 bytes)', '🔐'.repeat(64)],
    ['whitespace only (the node does not trim)', '   '],
    ['a non-breaking space', 'a b'],
    ['a regional-indicator flag', '🇰🇷'],
    ['a variation selector', '❤️'],
    ['markup', '<script>alert(1)</script>'],
    ['SQL-looking text', "'; DROP TABLE x; --"],
    ['wildcards', '%_\\'],
    ['one byte', 'a'],
  ])('accepts a domain of %s', (_l, d) => {
    expect(oprfNamesFor(req({oprfDomain: d, scope: 's'})).domainName).toBe(d);
  });

  it('refuses a request with no inputs object', () => {
    expect(() => oprfNamesFor(req(null))).toThrow(OprfNameRefusedError);
    expect(() => oprfNamesFor(req('x'))).toThrow(OprfNameRefusedError);
    expect(() => oprfNamesFor(req([]))).toThrow(OprfNameRefusedError);
  });

  it('an in-app proof uses the app\'s own domain and its own scope', () => {
    expect(oprfNamesFor(null, 'lab')).toEqual({domainName: IN_APP_OPRF_DOMAIN, scopeName: 'lab'});
    expect(() => oprfNamesFor(null, '')).toThrow(OprfNameRefusedError);
  });

  it('shows a usable domain and nothing for an unusable one', () => {
    expect(requesterDomainForDisplay({oprfDomain: 'a.example'})).toBe('a.example');
    expect(requesterDomainForDisplay({oprfDomain: 'a‮'})).toBeNull();
    expect(requesterDomainForDisplay({})).toBeNull();
    expect(requesterDomainForDisplay(null)).toBeNull();
  });
});

describe('environments, circuits and the pinned key', () => {
  const STAGING = {
    coinbase_attestation: 'coinbase-kyc',
    coinbase_country_attestation: 'coinbase-country',
    giwa_attestation: 'upbit-kyc',
    human_passport_score: 'human-passport',
    // Temporary: Coinbase KYC's key until Binance KYC has one of its own.
    binance_attestation: 'coinbase-kyc',
  } as const;

  it('production has no network and no key: refused by name, never the test network (E3011)', () => {
    expect(OPRF_NETWORKS.production).toBeNull();
    expect(OPRF_KEY_HASHES[OPRF_ENVIRONMENT_OF.production]).toBeNull();
    for (const c of OPRF_CIRCUIT_IDS) {
      for (const lookup of [pinnedOprfKeyHash, oprfNetworkFor, oprfProofTypeFor]) {
        let err: unknown;
        try { lookup('production', c); } catch (e) { err = e; }
        expect(err).toBeInstanceOf(OprfUnavailableError);
        expect((err as Error).message).toMatch(/'production' environment/);
        expect(oprfErrorCode(err)).toBe('E3011');
      }
    }
  });

  it('the table covers every OPRF circuit, no more', () => {
    for (const env of ['development', 'staging'] as const) {
      expect(Object.keys(OPRF_NETWORKS[env]!).sort()).toEqual([...OPRF_CIRCUIT_IDS].sort());
    }
    expect(Object.keys(STAGING).concat('dojang_playground').sort()).toEqual([...OPRF_CIRCUIT_IDS].sort());
  });

  it.each(Object.entries(STAGING))('development and staging send %s to the staging network as %s, under its own key', (c, proofType) => {
    for (const env of ['development', 'staging']) {
      const net = oprfNetworkFor(env, c);
      expect(net).toBe(OPRF_STAGING_NETWORK);
      expect(net.nodes).toEqual([
        'https://eu.node0.test.starter.oprf.taceo.network',
        'https://eu.node1.test.starter.oprf.taceo.network',
        'https://eu.node2.test.starter.oprf.taceo.network',
      ]);
      expect(net.threshold).toBe(2);
      expect(net.module).toBe('zkproofport');
      expect(net.auth).toEqual({kind: 'proof-type'});
      expect(oprfProofTypeFor(env, c)).toBe(proofType);
      expect(pinnedOprfKeyHash(env, c)).toBe(TACEO_STAGING_OPRF_KEYS[c as keyof typeof TACEO_STAGING_OPRF_KEYS].keyHash);
      expect(pinnedOprfKeyHash(env, c)).not.toBe(TEST_NETWORK_OPRF_KEY_HASH);
    }
  });

  it('development and staging keep dojang_playground on the public test network, with no proof type', () => {
    for (const env of ['development', 'staging']) {
      const net = oprfNetworkFor(env, 'dojang_playground');
      expect(net).toBe(OPRF_TEST_NETWORK);
      expect(net.module).toBe('basic');
      expect(net.threshold).toBe(2);
      expect(net.auth).toEqual({kind: 'test-api-key', apiKey: 'taceo_3ZfE55WkcNWRweh5rcfpUNpi'});
      expect(oprfProofTypeFor(env, 'dojang_playground')).toBeNull();
      expect(pinnedOprfKeyHash(env, 'dojang_playground')).toBe(TEST_NETWORK_OPRF_KEY_HASH);
    }
  });

  it.each(['prod', 'local', '', 'Production', undefined, null, 1, '__proto__', 'constructor'])('an unknown environment %p throws naming it', env => {
    expect(() => oprfNetworkFor(env, 'coinbase_attestation')).toThrow(`Unknown environment '${String(env)}'`);
    expect(() => oprfProofTypeFor(env, 'coinbase_attestation')).toThrow(`Unknown environment '${String(env)}'`);
    expect(() => pinnedOprfKeyHash(env, 'coinbase_attestation')).toThrow(`Unknown environment '${String(env)}'`);
  });

  it.each(['oidc_domain_attestation', 'coinbase-kyc', 'upbit-kyc', 'COINBASE_ATTESTATION', '', '__proto__', 'toString', undefined, null])('a circuit without an OPRF nullifier (%p) throws naming it', c => {
    expect(() => pinnedOprfKeyHash('staging', c)).toThrow(`'${String(c)}' has no OPRF nullifier`);
    expect(() => oprfNetworkFor('staging', c)).toThrow(`'${String(c)}' has no OPRF nullifier`);
    expect(() => oprfProofTypeFor('staging', c)).toThrow(`'${String(c)}' has no OPRF nullifier`);
  });
});

describe('the auth map each network is sent', () => {
  const signed = {domainName: 'vote.example', scopeName: 'poll-1', deadline: 1_800_000_540, proofHex: '0x0707'};

  it('the staging network gets exactly proofType and the five request-auth fields, no API key', () => {
    const auth = authFor(OPRF_STAGING_NETWORK, 'coinbase_attestation', 'coinbase-kyc', signed);
    expect(auth).toEqual({
      proofType: 'coinbase-kyc', version: 'request-auth-v1', domainName: 'vote.example', scopeName: 'poll-1', deadline: 1_800_000_540, proof: '0x0707',
    });
    expect(Object.keys(auth)).toHaveLength(6);
    expect('api_key' in auth).toBe(false);
  });

  it('the public test network gets the API key and the request-auth fields, no proofType', () => {
    expect(authFor(OPRF_TEST_NETWORK, 'dojang_playground', null, signed)).toEqual({
      api_key: 'taceo_3ZfE55WkcNWRweh5rcfpUNpi', version: 'request-auth-v1', domainName: 'vote.example', scopeName: 'poll-1', deadline: 1_800_000_540, proof: '0x0707',
    });
  });

  it('routing and the proof-type table disagreeing is an error naming the circuit, never a request sent half-formed', () => {
    expect(() => authFor(OPRF_STAGING_NETWORK, 'dojang_playground', null, signed)).toThrow(/dojang_playground is routed to the 'zkproofport' module, which needs a proof type/);
    expect(() => authFor(OPRF_TEST_NETWORK, 'coinbase_attestation', 'coinbase-kyc', signed)).toThrow(/coinbase_attestation is routed to the 'basic' module, which takes no proof type, but core names 'coinbase-kyc'/);
  });

  it('an unknown auth kind is an error, not the last branch', () => {
    const odd = {...OPRF_TEST_NETWORK, auth: {kind: 'api-key-v2'}} as unknown as typeof OPRF_TEST_NETWORK;
    expect(() => authFor(odd, 'dojang_playground', null, signed)).toThrow(/Unknown OPRF auth kind/);
  });
});

describe('reading the OPRF values out of a proof (installed core, as ProofGenerationScreen reads the relay nullifier)', () => {
  const vec = (n: number) => Array.from({length: n}, (_, i) => '0x' + i.toString(16).padStart(64, '0'));
  it.each(OPRF_CIRCUIT_IDS.map(c => [c, OPRF_PUBLIC_INPUT_LAYOUTS[c]!] as const))('%s at its layout', (circuit, l) => {
    const got = readOprfPublicInputs(circuit, vec(l.count));
    expect(BigInt(got.oprfKeyHash)).toBe(BigInt(l.keyHash));
    expect(BigInt(got.nullifier)).toBe(BigInt(l.nullifier));
    expect([l.domain, l.scope]).toEqual([l.keyHash + 1, l.keyHash + 2]);
    // A count core names as an earlier circuit version (core 0.4.0-beta.12:
    // GIWA KYC 132 / Dojang 100, made before the device status statement) is
    // refused by that name; any other wrong count by the plain count error.
    const superseded: Readonly<Record<number, string>> = (l as {superseded?: Record<number, string>}).superseded ?? {};
    for (const n of [l.count + 61, l.count - 1, l.count - 2, ...Object.keys(superseded).map(Number)]) {
      if (Object.prototype.hasOwnProperty.call(superseded, n)) {
        expect(() => readOprfPublicInputs(circuit, vec(n))).toThrow(`This is a ${superseded[n]} (${n} public inputs). Only current ${circuit} proofs (${l.count} public inputs)`);
      } else {
        expect(() => readOprfPublicInputs(circuit, vec(n))).toThrow(/public inputs; got/);
      }
    }
    const atP = vec(l.count);
    atP[l.nullifier] = '0x' + P.toString(16);
    expect(() => readOprfPublicInputs(circuit, atP)).toThrow(/not below the field modulus/);
  });
  it('GIWA KYC and Dojang v1 proofs (no device status statement) are refused by name', () => {
    expect(() => readOprfPublicInputs('giwa_attestation', vec(132))).toThrow(/GIWA KYC proof made before the device status statement/);
    expect(() => readOprfPublicInputs('dojang_playground', vec(100))).toThrow(/Dojang Playground proof made before the device status statement/);
  });
  it('an unknown circuit throws', () => {
    expect(() => readOprfPublicInputs('oidc_domain_attestation', vec(214))).toThrow(/has no OPRF nullifier/);
  });
});

describe('deadline and typed data', () => {
  const now = 1_800_000_000;
  it.each([
    [now - 1, /has passed/], [now + 601, /more than 600 s/], [1.5, /non-negative integer/], [-1, /non-negative integer/],
  ])('refuses deadline %p', (deadline, msg) => {
    expect(oprfDeadlineError(deadline, now)).toMatch(msg);
    expect(() => oprfRequestTypedData({domainName: 'a', scopeName: 'b', deadline: deadline as number, nowSeconds: now})).toThrow(msg);
  });
  it.each([now, now + 600])('accepts deadline %p', deadline => {
    expect(oprfDeadlineError(deadline, now)).toBeNull();
  });
});

describe('points', () => {
  const v = vectors.evaluations[0];
  const offCurve = {x: '0x01', y: '0x02'};
  it.each([
    ['an off-curve public key', {publicKey: offCurve}],
    ['an off-curve response', {blindedResponse: offCurve}],
    ['the identity as public key', {publicKey: {x: '0x00', y: '0x01'}}],
    ['the identity as response', {blindedResponse: {x: '0x00', y: '0x01'}}],
    ['a coordinate at p', {publicKey: {x: '0x' + P.toString(16), y: v.publicKey.y}}],
  ])('the DLog check refuses %s', (_l, over) => {
    expect(() => verifyOprfDlogEquality({publicKey: v.publicKey, blindedQuery: v.blindedQuery, blindedResponse: v.blindedResponse, e: v.dlogE, s: v.dlogS, ...over})).toThrow();
  });
  it('a point of order 2 (outside the prime-order subgroup) is refused', () => {
    expect(() => unblindOprfResponse({x: '0x00', y: '0x' + (P - 1n).toString(16)}, v.beta)).toThrow(/subgroup/);
  });
  it('e + 1 does not verify', () => {
    expect(verifyOprfDlogEquality({publicKey: v.publicKey, blindedQuery: v.blindedQuery, blindedResponse: v.blindedResponse,
      e: '0x' + (BigInt(v.dlogE) + 1n).toString(16), s: v.dlogS})).toBe(false);
  });
  it('a zero blinding factor is refused', () => {
    expect(() => blindOprfQuery(v.query, '0x00')).toThrow(/zero/);
    expect(() => finalizeOprf({address: v.address, domain: v.domain, scope: v.scope, beta: '0x00', publicKey: v.publicKey,
      blindedResponse: v.blindedResponse, dlogE: v.dlogE, dlogS: v.dlogS})).toThrow(/zero/);
  });
  it('domain and scope swapped is another query, and the answer is refused for it', () => {
    expect(() => finalizeOprf({address: v.address, domain: v.scope, scope: v.domain, beta: v.beta, publicKey: v.publicKey,
      blindedResponse: v.blindedResponse, dlogE: v.dlogE, dlogS: v.dlogS})).toThrow(/does not verify/);
  });
  void GENERATOR; void IDENTITY;
});

describe('the request proof\'s witness', () => {
  // The fixture is anvil account 0's signature; ethers signs deterministically (RFC 6979), so signing the same
  // typed data with that key gives the Prover.toml's signature.
  const anvil0 = new ethers.Wallet('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
  const typed = oprfRequestTypedData({domainName: fixture.domainName, scopeName: fixture.scopeName, deadline: fixture.deadline, nowSeconds: fixture.deadline - 1});
  let signature = '';
  beforeAll(async () => {
    signature = await anvil0._signTypedData(typed.domain, {OprfRequest: [...typed.types.OprfRequest]}, typed.message);
  });
  const hexB = (b: number[]) => b.map(x => '0x' + x.toString(16).padStart(2, '0'));

  it('equals circuits/oprf-request-auth/Prover.toml, input for input', () => {
    const inputs = requestAuthInputs({domainName: fixture.domainName, scopeName: fixture.scopeName, deadline: fixture.deadline, signature}, fixture.address, fixture.beta);
    expect(inputs).toEqual([
      ...hexB(fixture.digest), fixture.domain, fixture.scope,
      ...hexB(fixture.user_pubkey_x), ...hexB(fixture.user_pubkey_y), ...hexB(fixture.user_signature), fixture.beta,
    ]);
  });

  it('the expected public inputs equal the proof bb wrote for that witness', () => {
    const v = vectors.evaluations[0];
    const exp = expectedRequestAuthPublicInputs({domainName: fixture.domainName, scopeName: fixture.scopeName, deadline: fixture.deadline}, v.blindedQuery);
    // Digest bytes: the Prover.toml's (the circuit's target/proof was written for
    // another deadline -- a stale proof file in circuits, so only 32-35 are compared with it).
    expect(exp.slice(0, 32).map(x => Number(BigInt(x)))).toEqual(fixture.digest);
    expect(exp.slice(32)).toEqual(fixture.publicInputs.slice(32));
    expect(fixture.proofBytes).toBe(REQUEST_AUTH_PROOF_BYTES);
    expect(() => checkRequestAuthProof({proof: new Uint8Array(REQUEST_AUTH_PROOF_BYTES), publicInputs: exp}, exp)).not.toThrow();
    const tampered = [...exp];
    tampered[33] = exp[32];
    expect(() => checkRequestAuthProof({proof: new Uint8Array(REQUEST_AUTH_PROOF_BYTES), publicInputs: tampered}, exp)).toThrow(/public input 33/);
  });

  it('a signature by another wallet is refused before proving', () => {
    expect(() => requestAuthInputs({domainName: fixture.domainName, scopeName: fixture.scopeName, deadline: fixture.deadline, signature},
      '0x' + '11'.repeat(20), fixture.beta)).toThrow(/signed by 0xf39F/i);
  });

  it('a signature over another deadline recovers another key, refused', () => {
    expect(() => requestAuthInputs({domainName: fixture.domainName, scopeName: fixture.scopeName, deadline: fixture.deadline + 1, signature},
      fixture.address, fixture.beta)).toThrow(/signed by/);
  });
});

describe('the eleven values go where the circuits read them', () => {
  const o = vectorOprf();
  it('four public in order, seven private in order', () => {
    expect(oprfPublicInputs(o)).toEqual([o.oprf_key_hash, o.domain, o.scope, o.nullifier]);
    expect(oprfPrivateInputs(o)).toEqual([o.oprf_public_key_x, o.oprf_public_key_y, o.oprf_beta, o.oprf_dlog_e, o.oprf_dlog_s, o.oprf_response_x, o.oprf_response_y]);
  });
  it('refuses a missing or malformed value', () => {
    expect(() => oprfPublicInputs({...o, nullifier: undefined as unknown as string})).toThrow(/nullifier/);
    expect(() => oprfPrivateInputs({...o, oprf_beta: '0x01'})).toThrow(/oprf_beta/);
  });
  it('the statement\'s scope bytes are keccak256 mod p, not the raw keccak', () => {
    // 'zkproofport.app' is a name whose keccak256 is above p.
    const raw = ethers.utils.keccak256(ethers.utils.toUtf8Bytes('zkproofport.app'));
    expect(BigInt(raw) >= P).toBe(true);
    expect(BigInt(ethers.utils.hexlify(oprfScopeBytesOf('zkproofport.app')))).toBe(BigInt(raw) % P);
    expect(() => oprfScopeBytesOf('')).toThrow();
  });
});
