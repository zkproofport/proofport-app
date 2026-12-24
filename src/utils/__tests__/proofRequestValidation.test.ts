/*
 * WHY THIS EXISTS. `validateProofRequest` is what stands between a deep link
 * somebody wrote and the prover running on this phone, and `isProofportDeepLink`
 * decides whether a URL is treated as one of ours at all. Both were exported,
 * both were reachable from a link an app on the device can send, and neither
 * appeared in a single test.
 *
 * The circuit allow-list matters beyond input hygiene. CLAUDE.md pins the
 * canonical ids (`coinbase_attestation`, never `coinbase-kyc`, never
 * `CoinbaseKyc`) because the same string is the nullifier scope, the on-chain
 * lookup key and the DB column — a near-miss does not fail loudly, it fails as
 * "proof generated, nothing recognises it". So the list is asserted by name
 * here, and an invented spelling has to be refused.
 */
import {validateProofRequest, isProofportDeepLink} from '../deeplink';
import {ALL_CIRCUIT_IDS} from '../../config/circuitIds';
import type {ProofRequest} from '../deeplink';

/** The seven ids the app accepts. Written out so a silent addition shows up. */
const CANONICAL = [
  'coinbase_attestation',
  'coinbase_country_attestation',
  'oidc_domain_attestation',
  'giwa_attestation',
  'dojang_playground',
  'human_passport_score',
  'binance_attestation',
];

const base = (over: Partial<ProofRequest> = {}): ProofRequest =>
  ({
    requestId: '7f27684b-4b8f-4f68-bd88-4d805dc3b3d2',
    circuit: 'coinbase_attestation',
    inputs: {scope: 'zkproofport'},
    callbackUrl: 'https://relay.zkproofport.app/api/v1/proof/callback',
    ...over,
  } as ProofRequest);

describe('a proof request is checked before the prover runs', () => {
  it.each([
    ['requestId', {requestId: ''}, /Missing requestId/],
    ['circuit', {circuit: ''}, /Missing circuit/],
    ['callbackUrl', {callbackUrl: ''}, /Missing callbackUrl/],
  ])('refuses a request with no %s', (_l, over, msg) => {
    const r = validateProofRequest(base(over as Partial<ProofRequest>));
    expect(r.valid).toBe(false);
    expect(r.error).toMatch(msg);
  });

  it('accepts every canonical circuit id', () => {
    for (const circuit of CANONICAL) {
      const inputs: Record<string, unknown> = {scope: 'zkproofport'};
      if (circuit === 'coinbase_country_attestation') {
        inputs.countryList = ['US'];
        inputs.isIncluded = true;
      }
      if (circuit === 'human_passport_score') inputs.minScore = 20;
      const r = validateProofRequest(base({circuit, inputs} as Partial<ProofRequest>));
      expect({circuit, ...r}).toMatchObject({circuit, valid: true});
    }
  });

  it.each([
    'coinbase-kyc',
    'CoinbaseKyc',
    'coinbase_attestation ',
    'COINBASE_ATTESTATION',
    'coinbase_attestation_v2',
    'attestation',
    '../coinbase_attestation',
    // Removed on 2026-10-13. A link that still names it is an unknown circuit.
    'arc_eligibility',
    // Korean mobile ID: not a circuit of this app, by either spelling.
    'mdl_kr_ownership',
    'mdl_kr_age',
    'mdl_kr_region',
    'mdl-kr-ownership',
    'mdl-kr-age',
    'mdl-kr-region',
  ])('refuses the invented or removed circuit %s', (circuit) => {
    const r = validateProofRequest(base({circuit} as Partial<ProofRequest>));
    expect(r.valid).toBe(false);
    expect(r.error).toMatch(/Invalid circuit type/);
    expect(r.error).toContain(circuit);
  });

  it('accepts exactly the published ids, no more', () => {
    expect([...CANONICAL].sort()).toEqual([...ALL_CIRCUIT_IDS].sort());
  });

  it.each(['giwa_attestation', 'dojang_playground'])('%s needs a scope, and a well-formed userAddress when one is given', circuit => {
    expect(validateProofRequest(base({circuit, inputs: {}} as Partial<ProofRequest>)).error).toMatch(/Missing required scope/);
    expect(validateProofRequest(base({circuit, inputs: {scope: 's', userAddress: '0x12'}} as Partial<ProofRequest>)).error)
      .toMatch(/Invalid userAddress/);
    expect(validateProofRequest(base({circuit, inputs: {scope: 's'}} as Partial<ProofRequest>)).valid).toBe(true);
  });

  it('coinbase_attestation needs a scope', () => {
    expect(validateProofRequest(base({inputs: {}} as Partial<ProofRequest>)).error).toMatch(
      /Missing required scope/,
    );
  });

  it.each([
    ['not hex', '0xZZZZ'],
    ['too short', '0x1234'],
    ['no prefix', 'a'.repeat(40)],
    ['too long', `0x${'a'.repeat(41)}`],
  ])('refuses a userAddress that is %s', (_l, userAddress) => {
    const r = validateProofRequest(
      base({inputs: {scope: 'zkproofport', userAddress}} as Partial<ProofRequest>),
    );
    expect(r.valid).toBe(false);
    expect(r.error).toMatch(/Invalid userAddress/);
  });

  it('accepts a well-formed userAddress, and accepts none at all', () => {
    const good = `0x${'a'.repeat(40)}`;
    expect(
      validateProofRequest(base({inputs: {scope: 'x', userAddress: good}} as Partial<ProofRequest>))
        .valid,
    ).toBe(true);
    expect(validateProofRequest(base({inputs: {scope: 'x'}} as Partial<ProofRequest>)).valid).toBe(
      true,
    );
  });

  it.each([
    ['no countryList', {isIncluded: true}, /countryList is required/],
    ['empty countryList', {countryList: [], isIncluded: true}, /countryList is required/],
    ['countryList not an array', {countryList: 'US', isIncluded: true}, /countryList is required/],
    ['no isIncluded', {countryList: ['US']}, /isIncluded is required/],
    ['isIncluded not a boolean', {countryList: ['US'], isIncluded: 'yes'}, /isIncluded is required/],
    // Coinbase Country v2: the scope is a public input and in the device
    // statement, and the list is at most 10 two-letter codes.
    ['no scope', {countryList: ['US'], isIncluded: true, scope: undefined}, /Missing required scope/],
    ['an empty scope', {countryList: ['US'], isIncluded: true, scope: ''}, /Missing required scope/],
    ['11 countries', {countryList: ['AA', 'AB', 'AC', 'AD', 'AE', 'AF', 'AG', 'AH', 'AI', 'AJ', 'AK'], isIncluded: true}, /11 entries; at most 10/],
    ['a lowercase code', {countryList: ['kr'], isIncluded: true}, /"kr" is not an ISO 3166-1 alpha-2 code/],
    ['a three-letter code', {countryList: ['KOR'], isIncluded: true}, /"KOR" is not/],
    ['a one-letter code', {countryList: ['K'], isIncluded: true}, /"K" is not/],
    ['a Korean name', {countryList: ['한국'], isIncluded: true}, /"한국" is not/],
    ['an emoji flag', {countryList: ['🇰🇷'], isIncluded: true}, /is not an ISO/],
    ['wildcards', {countryList: ['%_'], isIncluded: true}, /"%_" is not/],
    ['a markup string', {countryList: ['<script>'], isIncluded: true}, /is not an ISO/],
    ['a number', {countryList: [82], isIncluded: true}, /82 is not/],
    ['a null entry', {countryList: [null], isIncluded: true}, /null is not/],
    ['whitespace around a code', {countryList: [' KR'], isIncluded: true}, /" KR" is not/],
  ])('country attestation with %s is refused', (_l, inputs, msg) => {
    const r = validateProofRequest(
      base({circuit: 'coinbase_country_attestation', inputs: {scope: 'zkproofport', ...inputs}} as Partial<ProofRequest>),
    );
    expect(r.valid).toBe(false);
    expect(r.error).toMatch(msg);
  });

  it.each([
    ['one country', ['KR']],
    ['ten countries, the circuit\'s maximum', ['AA', 'AB', 'AC', 'AD', 'AE', 'AF', 'AG', 'AH', 'AI', 'KR']],
    ['a repeated country', ['KR', 'KR']],
  ])('country attestation with %s is accepted', (_l, countryList) => {
    for (const isIncluded of [true, false]) {
      const r = validateProofRequest(
        base({circuit: 'coinbase_country_attestation', inputs: {scope: 'zkproofport', countryList, isIncluded}} as Partial<ProofRequest>),
      );
      expect(r).toEqual({valid: true});
    }
  });

  describe('Coinbase Country v2 takes an optional EIP-712 action, as Coinbase KYC v2 does', () => {
    const action = {
      domain: {name: 'Forum', version: '1', chainId: 84532, verifyingContract: '0x1111111111111111111111111111111111111111'},
      types: {Join: [{name: 'topicId', type: 'string'}]},
      primaryType: 'Join',
      message: {topicId: '한국어 topic'},
    };
    const country = (extra: Record<string, unknown>) => validateProofRequest(
      base({circuit: 'coinbase_country_attestation', inputs: {scope: 'zkproofport', countryList: ['KR'], isIncluded: true, ...extra}} as Partial<ProofRequest>),
    );
    it('accepts one, and none', () => {
      expect(country({action})).toEqual({valid: true});
      expect(country({})).toEqual({valid: true});
    });
    it('still checks it', () => {
      expect(country({action: {...action, primaryType: ''}}).valid).toBe(false);
      expect(country({action: {...action, message: {}}}).valid).toBe(false);
    });
  });

  it('oidc_domain_attestation needs a scope', () => {
    const r = validateProofRequest(
      base({circuit: 'oidc_domain_attestation', inputs: {}} as Partial<ProofRequest>),
    );
    expect(r.valid).toBe(false);
    expect(r.error).toMatch(/scope/);
  });

  it.each([['whitespace', ' \t'], ['empty', ''], ['a number', 7], ['null', null]])(
    'oidc_domain_attestation refuses a scope that is %s (it is half of the ID token nonce)',
    (_label, scope) => {
      const r = validateProofRequest(base({circuit: 'oidc_domain_attestation', inputs: {scope}} as Partial<ProofRequest>));
      expect(r.valid).toBe(false);
      expect(r.error).toMatch(/scope/);
    },
  );

  it('oidc_domain_attestation accepts a Korean scope', () => {
    expect(validateProofRequest(base({circuit: 'oidc_domain_attestation', inputs: {scope: '한국어 🚀'}} as Partial<ProofRequest>)).valid).toBe(true);
  });
});

describe('only our own proof links are treated as ours', () => {
  it.each([
    'zkproofport://proof-request?data=abc',
    'ZKPROOFPORT://PROOF-REQUEST?data=abc',
    'zkproofport://proof-request',
  ])('accepts %s', (url) => {
    expect(isProofportDeepLink(url)).toBe(true);
  });

  it.each([
    ['another app entirely', 'evilapp://proof-request?data=abc'],
    ['our scheme, a different action', 'zkproofport://wallet-callback?x=1'],
    ['https, not our scheme', 'https://zkproofport.app/proof-request'],
    ['scheme as a path', 'https://evil.test/zkproofport://proof-request'],
    ['empty', ''],
  ])('refuses %s', (_l, url) => {
    expect(isProofportDeepLink(url)).toBe(false);
  });

  it('the check is a prefix, with no boundary after "proof-request"', () => {
    // Recorded as observed, not endorsed: `proof-requestXYZ` also matches.
    // Harmless today because parsing happens afterwards and rejects nonsense,
    // but if that ever stops being true, this is where the assumption lives.
    expect(isProofportDeepLink('zkproofport://proof-requestXYZ')).toBe(true);
  });
});
