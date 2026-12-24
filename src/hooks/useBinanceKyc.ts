/**
 * useBinanceKyc -- proves a wallet holds a Binance verification token (BABT).
 *
 * The same steps as useGiwaKyc (load VK -> validate the issuing transaction ->
 * sign -> recover the key -> OPRF nullifier -> inputs -> prove -> parse), with
 * the token's mint transaction, Binance's operator list and the holding
 * statement in place of GIWA's.
 */
import {useState, useCallback, useRef} from 'react';
import {describeWalletError, signingFailure} from '../utils/walletError';
import {ethers} from 'ethers';
import {
  parseProofWithPublicInputs,
  type ProofWithPublicInputs,
} from 'mopro-ffi';
import {circuitFilesForProof, proveCircuit} from '../utils/proofRun';
import {publicInputCountOf} from '../utils/circuitPublicInputs';
import {verifyProofOffChainWithMopro, verifyProofOnChainWithCore} from '../utils/proofVerification';
import {
  getAssetPath,
  arrayBufferToHex,
  walletSigning,
  recoverSignerPubkey,
  clearProofCache,
  ensureStorageAvailable,
  ensureWalletOnChain,
  loadVkFromAssets,
} from '../utils';
import {BINANCE_OPERATORS, verifyBinanceMintTx} from '../utils/binanceKyc';
import {binanceCircuitInputs} from '../utils/binanceStatementInputs';
import {HOLDING_CIRCUIT, HOLDING_OFFSET} from '../appAttest/holdingStatement';
import {checkStatementAge} from '../appAttest/revocationStatement';
import type {StatementWitness} from '../utils/statementSignerInputs';
import {APPLE_APP_ATTEST_CA1_KEY_HASH} from '../appAttest/constants';
import {signedDigestOf} from '../utils/signedAction';
import {artifactSourceFor} from '../config/circuitArtifacts';
import {getCircuitDisplayName} from '../utils/circuit';
import {currentSignerVariant, wireSignerVariant, type WireSignerVariant} from '../config/signerPlatform';
import {requireVerifierForVariant} from '../utils/proofSignerVariant';
import type {TypedAction} from '../config/circuitIds';
import {
  type CircuitName,
} from '../config';
import {assertOprfAvailable, oprfInputsForProof, oprfStepCode} from '../oprf/device';
import type {ProofStatus} from '../types';
import type {Step} from '../components';

const CIRCUIT_NAME = HOLDING_CIRCUIT;

let _cachedVk: ArrayBuffer | null = null;
let _cachedFullProof: ArrayBuffer | null = null;
let _cachedParsedProof: ParsedProofData | null = null;

export interface BinanceKycProofInputs {
  userAddress: string;
  /** The transaction that issued this wallet's token (utils/binanceMintSearch.ts). */
  rawTransaction: string;
  scopeString: string;
  /**
   * The id of the request this proof answers: the relay request's id, or the
   * one minted for an in-app proof. It is in signal_hash's preimage
   * (utils/signalHash.ts), so the requester can check the proof answers it.
   */
  requestId: string;
  /**
   * The OPRF domain: the requesting dApp's `oprfDomain`, or the in-app
   * domain (src/oprf/requestNames.ts). With `scopeString` it keys the
   * nullifier.
   */
  oprfDomain: string;
  /**
   * The EIP-712 action this proof authorizes, when a dapp sent one.
   *
   * Optional, and the circuit is what makes it optional: with an action the
   * wallet signs the typed data and `signal_hash` goes out as zeros; without
   * one it personal_signs `signal_hash` and the EIP-712 pair goes out as
   * zeros. The circuit refuses a request that fills both.
   */
  action?: TypedAction;
  /**
   * Required: this phone's signed statement (App Attest on iPhone, Android key
   * attestation on Android) that the wallet holds the token, made right before the wallet is asked to sign
   * (src/appAttest/holdingStatement.ts).
   */
  appAttest: {witness: StatementWitness};
}

export interface EthereumProvider {
  request: (args: {method: string; params?: unknown[]}) => Promise<unknown>;
  getSelectedAddress?: () => Promise<string | undefined>;
  getChainId?: () => Promise<string | undefined>;
}

export interface ParsedProofData {
  proofHex: string;
  publicInputsHex: string[];
  numPublicInputs: number;
  /** Which package of the circuit id made it (the callback's `signerVariant`). */
  signerVariant: WireSignerVariant;
}

export interface UseBinanceKycReturn {
  status: ProofStatus;
  isLoading: boolean;
  vk: ArrayBuffer | null;
  proof: ArrayBuffer | null;
  fullProof: ArrayBuffer | null;
  parsedProof: ParsedProofData | null;
  signalHash: Uint8Array | null;
  proofSteps: Step[];
  generateProofWithSteps: (
    inputs: BinanceKycProofInputs,
    ethereum: EthereumProvider | null,
    addLog: (msg: string) => void,
  ) => Promise<void>;
  verifyProofOffChain: (addLog: (msg: string) => void) => Promise<boolean>;
  /**
   * Check a generated proof against its verifier contract.
   *
   * `circuit` is required and is checked against what this hook proves. Every
   * hook took only a logger and looked up its own circuit on the BUILD's
   * default network, which is wrong the moment a circuit is pinned elsewhere —
   * a proof from a circuit on another chain was tested against the Coinbase
   * contract on Base Sepolia and reported "failed" while being valid.
   */
  verifyProofOnChain: (
    circuit: CircuitName,
    addLog: (msg: string) => void,
  ) => Promise<boolean>;
  validateTransaction: (
    rawTx: string,
    userAddress: string,
    addLog: (msg: string) => void,
  ) => boolean;
  resetSteps: () => void;
  resetProofCache: () => void;
}

const INITIAL_PROOF_STEPS: Step[] = [
  {id: 'vk', label: 'Load Verification Key', status: 'pending'},
  {id: 'validate', label: 'Validate the token\'s issuing transaction', status: 'pending'},
  {id: 'signal', label: 'Prepare the request to sign', status: 'pending'},
  {id: 'sign', label: 'Sign with wallet', status: 'pending'},
  {id: 'pubkey', label: 'Recover public key', status: 'pending'},
  {id: 'scope', label: 'Obtain the private nullifier', status: 'pending'},
  {id: 'inputs', label: 'Prepare circuit inputs', status: 'pending'},
  {id: 'storage', label: 'Check storage availability', status: 'pending'},
  {id: 'proof', label: 'Generate ZK proof', status: 'pending'},
  {id: 'parse', label: 'Parse proof (extract public inputs)', status: 'pending'},
  {id: 'cleanup', label: 'Clean up cache', status: 'pending'},
];

export const useBinanceKyc = (): UseBinanceKycReturn => {
  const [status, setStatus] = useState<ProofStatus>('Ready');
  const [isLoading, setIsLoading] = useState(false);
  const [vk, setVk] = useState<ArrayBuffer | null>(null);
  const [proof, setProof] = useState<ArrayBuffer | null>(null);
  const [fullProof, setFullProof] = useState<ArrayBuffer | null>(null);
  const [parsedProof, setParsedProof] = useState<ParsedProofData | null>(null);
  const [signalHash, setSignalHash] = useState<Uint8Array | null>(null);
  const [proofSteps, setProofSteps] = useState<Step[]>(INITIAL_PROOF_STEPS);

  const isSigningRef = useRef(false);

  const updateStep = useCallback((stepId: string, updates: Partial<Step>) => {
    setProofSteps(prev =>
      prev.map(step => (step.id === stepId ? {...step, ...updates} : step)),
    );
  }, []);

  const resetSteps = useCallback(() => {
    setProofSteps(INITIAL_PROOF_STEPS);
    setParsedProof(null);
  }, []);

  const validateTransaction = useCallback(
    (rawTx: string, userAddress: string, addLog: (msg: string) => void): boolean => {
      try {
        const {operator} = verifyBinanceMintTx(rawTx, userAddress);
        addLog(`Issuing transaction is valid. Operator: ${operator}`);
        return true;
      } catch (e) {
        addLog(`Validation failed: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    },
    [],
  );

  const generateProofWithSteps = useCallback(
    async (
      inputs: BinanceKycProofInputs,
      ethereum: EthereumProvider | null,
      addLog: (msg: string) => void,
    ) => {
      if (!inputs.userAddress) {
        addLog('Please connect wallet first');
        return;
      }
      if (!inputs.rawTransaction) {
        addLog('Please provide the issuing transaction');
        return;
      }

      setIsLoading(true);
      setStatus('Generating proof...');
      resetSteps();
      addLog('=== Starting Binance KYC Proof Generation ===');

      let currentVk: ArrayBuffer | null = null;
      let currentProof: ArrayBuffer | null = null;
      let currentSignalHash: Uint8Array | null = null;
      let userSignature: string | undefined;
      let userPubkey: string | undefined;

      try {
        // Always: downloadCircuitFiles owns the version
        // check and only fetches what is missing or stale. Gating it on the
        // files existing let a stale copy prove -- and since the startup
        // prefetch skips Laboratory circuits while the switch is off, this is
        // the one place a lab circuit's cache is brought up to date.
        const statement = inputs.appAttest;
        if (!statement?.witness) {
          throw new Error(`${getCircuitDisplayName(CIRCUIT_NAME)} needs a device statement; none was made for this request.`);
        }
        const signerVariant = currentSignerVariant();
        // A proof with no verifier in this build could be checked by nobody
        // (E2018): refused before the circuit files are fetched.
        requireVerifierForVariant(CIRCUIT_NAME, signerVariant);
        const artifact = artifactSourceFor(CIRCUIT_NAME, signerVariant);
        if (!artifact) throw new Error(`No pinned circuit files for ${CIRCUIT_NAME}`);
        addLog(`[Statement] ${getCircuitDisplayName(CIRCUIT_NAME)}, ${signerVariant} signer (circuits ${artifact.ref}, ${artifact.remoteFileName})`);
        checkStatementAge(statement.witness.attestedAt, Math.floor(Date.now() / 1000));
        await circuitFilesForProof(CIRCUIT_NAME, addLog);

        // Step 1: VK
        updateStep('vk', {status: 'in_progress'});
        // No OPRF network or key for this build (production today): refused
        // before anything is fetched or signed.
        assertOprfAvailable(CIRCUIT_NAME);
        addLog('Step 1: Loading verification key...');
        const vkStartTime = Date.now();
        currentVk = await loadVkFromAssets(CIRCUIT_NAME, addLog);
        const vkElapsed = Date.now() - vkStartTime;
        setVk(currentVk);
        _cachedVk = currentVk;
        updateStep('vk', {
          status: 'completed',
          detail: `${currentVk.byteLength} bytes (${vkElapsed}ms)`,
        });

        // Step 2: Validate tx
        updateStep('validate', {status: 'in_progress'});
        addLog("Step 2: Validating the token's issuing transaction...");
        const mint = verifyBinanceMintTx(inputs.rawTransaction, inputs.userAddress);
        updateStep('validate', {
          status: 'completed',
          detail: `Operator: ${mint.operator.slice(0, 10)}... (${mint.operatorIndex + 1} of ${BINANCE_OPERATORS.length})`,
        });
        addLog(`Issued by a listed operator: ${mint.operator}`);

        // Step 3: signal hash
        updateStep('signal', {status: 'in_progress'});
        // Every request is signed as typed data (the dApp's action, or the
        // readable proof request), so signal_hash goes out as zeros.
        currentSignalHash = new Uint8Array(32);
        setSignalHash(currentSignalHash);
        const signing = walletSigning({scope: inputs.scopeString, circuitId: CIRCUIT_NAME, requestId: inputs.requestId}, inputs.action);
        const signalHashHex = Buffer.from(currentSignalHash).toString('hex');
        updateStep('signal', {
          status: 'completed',
          detail: `0x${signalHashHex.slice(0, 16)}...`,
        });

        // Step 4: sign
        updateStep('sign', {status: 'in_progress'});
        addLog('Step 4: Requesting signature from wallet...');
        if (!ethereum) {
          throw new Error('Wallet provider not available');
        }
        // One decision for the request, the recovery and the circuit inputs.
        // Three separate reads of `inputs.action` is how the Coinbase flow
        // drifted apart twice in one day.
        const signed = signing.signed;
        {
          // The statement the device signed names the digest this request
          // makes the wallet sign: checked before the wallet is asked.
          const bound = ethers.utils.hexlify(statement.witness.clientData.slice(HOLDING_OFFSET.digest, HOLDING_OFFSET.digest + 32));
          if (bound.toLowerCase() !== signedDigestOf(signed).toLowerCase()) {
            throw new Error(`The device statement binds request ${bound}, this request signs ${signedDigestOf(signed)}`);
          }
        }
        const selectedAddr = await ethereum.getSelectedAddress?.();
        const from = selectedAddr || inputs.userAddress;
        if (inputs.action) {
          addLog(`[Sign] Typed action: ${inputs.action.primaryType}`);
          await ensureWalletOnChain(ethereum, CIRCUIT_NAME, addLog);
          addLog(`[Sign] Contract: ${inputs.action.domain.verifyingContract}`);
        }

        if (isSigningRef.current) {
          throw new Error('Signing already in progress');
        }

        try {
          isSigningRef.current = true;
          // `personal_sign` takes [message, from]; `eth_signTypedData_v4`
          // takes [from, payload]. The order differs and is easy to reverse.
          const result = await ethereum.request({
            method: signed.method,
            params:
              signed.method === 'personal_sign'
                ? [...signed.params, from]
                : [from, ...signed.params],
          });
          userSignature = result as string;
          if (!userSignature) throw new Error('Empty signature returned');
        } catch (signError) {
          // The wallet's JSON-RPC error arrives as a plain object; its code and
          // message go to the log and the step detail, never "[object Object]".
          addLog(`[Sign] Wallet answered with an error: ${describeWalletError(signError)}`);
          throw signingFailure(signError);
        } finally {
          isSigningRef.current = false;
        }
        updateStep('sign', {
          status: 'completed',
          detail: `${userSignature.slice(0, 20)}...`,
        });

        // Step 5: recover pubkey
        updateStep('pubkey', {status: 'in_progress'});
        // Against whatever was actually signed. Recovering a typed-data
        // signature as though it were personal_sign returns a well-formed key
        // for a wallet nobody controls, and the circuit then fails on "User
        // pubkey does not match address" -- pointing at the address.
        userPubkey = recoverSignerPubkey(signed, userSignature);
        updateStep('pubkey', {
          status: 'completed',
          detail: `${userPubkey.slice(0, 20)}...`,
        });

        // Step 6: the OPRF nullifier (the wallet signs the OPRF request)
        updateStep('scope', {status: 'in_progress'});
        const oprf = await oprfInputsForProof({
          circuit: CIRCUIT_NAME,
          address: inputs.userAddress,
          from,
          domainName: inputs.oprfDomain,
          scopeName: inputs.scopeString,
          ethereum,
          log: addLog,
        });
        updateStep('scope', {status: 'completed', detail: `nullifier ${oprf.nullifier.slice(0, 18)}...`});

        // Step 7: prepare circuit inputs
        updateStep('inputs', {status: 'in_progress'});
        const flatInputs = binanceCircuitInputs({
          variant: signerVariant,
          userAddress: inputs.userAddress,
          userSignature,
          userPubkey,
          signedDigest: signedDigestOf(signed),
          publicHashes: signed.publicHashes,
          rawTransaction: inputs.rawTransaction,
          oprf,
          witness: statement.witness,
          pinnedCaKeyHash: APPLE_APP_ATTEST_CA1_KEY_HASH,
        });
        updateStep('inputs', {
          status: 'completed',
          detail: `${flatInputs.length} input values`,
        });

        // Step 8: storage
        updateStep('storage', {status: 'in_progress'});
        const hasSpace = await ensureStorageAvailable(500, addLog);
        if (!hasSpace) {
          throw new Error('Insufficient storage for proof generation');
        }
        updateStep('storage', {status: 'completed', detail: 'OK'});

        // Step 9: prove
        updateStep('proof', {status: 'in_progress'});
        const circuitPath = await getAssetPath(`${CIRCUIT_NAME}.json`);
        const srsPath = await getAssetPath(`${CIRCUIT_NAME}.srs`);
        const proofStartTime = Date.now();
        currentProof = await proveCircuit({circuit: CIRCUIT_NAME, variant: signerVariant, circuitPath, srsPath, inputs: flatInputs, vk: currentVk, log: addLog});
        const proofElapsed = Date.now() - proofStartTime;
        setFullProof(currentProof);
        _cachedFullProof = currentProof;
        updateStep('proof', {
          status: 'completed',
          detail: `${currentProof!.byteLength} bytes (${proofElapsed}ms)`,
        });

        // Step 10: parse
        updateStep('parse', {status: 'in_progress'});
        const numPublicInputs = await publicInputCountOf(circuitPath);
        if (numPublicInputs !== artifact.publicInputCount) {
          throw new Error(
            `${CIRCUIT_NAME} has ${numPublicInputs} public inputs; this app reads ${artifact.publicInputCount}. The downloaded circuit is not the one the app was built for.`,
          );
        }
        const parsed: ProofWithPublicInputs = parseProofWithPublicInputs(
          currentProof!,
          numPublicInputs,
        );
        const proofHex = arrayBufferToHex(parsed.proof);
        const publicInputsHex: string[] = parsed.publicInputs.map(
          (pi: ArrayBuffer) => '0x' + arrayBufferToHex(pi),
        );
        const parsedData: ParsedProofData = {
          proofHex: '0x' + proofHex,
          publicInputsHex,
          numPublicInputs,
          signerVariant: wireSignerVariant(signerVariant),
        };
        setParsedProof(parsedData);
        _cachedParsedProof = parsedData;
        setProof(parsed.proof);
        updateStep('parse', {
          status: 'completed',
          detail: `proof.hex: ${proofHex.substring(0, 16)}... | ${numPublicInputs} public inputs`,
        });

        // Step 11: cleanup
        updateStep('cleanup', {status: 'in_progress'});
        await clearProofCache(addLog);
        updateStep('cleanup', {status: 'completed', detail: 'Cache cleared'});

        setStatus('Proof ready');
        addLog('=== Binance KYC Proof Generation Complete ===');
      } catch (error) {
        const errorMessage = describeWalletError(error);
        addLog(`Error: ${errorMessage}`);
        setStatus('Error generating proof');
        setProofSteps(prev =>
          prev.map(step =>
            step.status === 'in_progress'
              ? {...step, status: 'error', detail: errorMessage, ...oprfStepCode(error)}
              : step,
          ),
        );
      } finally {
        setIsLoading(false);
      }
    },
    [updateStep, resetSteps],
  );

  const verifyProofOffChain = useCallback(
    (addLog: (msg: string) => void): Promise<boolean> =>
      verifyProofOffChainWithMopro(CIRCUIT_NAME, vk || _cachedVk, fullProof || _cachedFullProof, {addLog, setStatus, setIsLoading}),
    [vk, fullProof],
  );

  const verifyProofOnChain = useCallback(
    async (circuit: CircuitName, addLog: (msg: string) => void): Promise<boolean> => {
      if (circuit !== CIRCUIT_NAME) {
        throw new Error(
          `This hook proves ${CIRCUIT_NAME}; it was asked to verify '${circuit}'.`,
        );
      }
      return verifyProofOnChainWithCore(circuit, parsedProof || _cachedParsedProof, {addLog, setStatus, setIsLoading});
    },
    [parsedProof],
  );

  const resetProofCache = useCallback(() => {
    _cachedVk = null;
    _cachedFullProof = null;
    _cachedParsedProof = null;
    setVk(null);
    setFullProof(null);
    setParsedProof(null);
    setProof(null);
    setSignalHash(null);
    resetSteps();
  }, [resetSteps]);

  return {
    status,
    isLoading,
    vk,
    proof,
    fullProof,
    parsedProof,
    signalHash,
    proofSteps,
    generateProofWithSteps,
    verifyProofOffChain,
    verifyProofOnChain,
    validateTransaction,
    resetSteps,
    resetProofCache,
  };
};
