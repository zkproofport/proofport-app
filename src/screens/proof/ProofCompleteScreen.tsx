import React, {useEffect, useState} from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import Clipboard from '@react-native-clipboard/clipboard';
import {useRoute, useNavigation, RouteProp} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useTranslation} from 'react-i18next';
import {Icon, Badge, Button, Card} from '../../components/ui';
import {useError, useThemeColors} from '../../context';
import type {ProofStackParamList} from '../../navigation/types';
import {useCoinbaseKyc, useCoinbaseCountry, useOidcDomain, useGiwaKyc, useDojangPlayground, useHumanPassport, useBinanceKyc, useLogs} from '../../hooks';
import {proofHistoryStore} from '../../stores';
import {getVerifierAddressSync, getNetworkConfigForCircuit, canonicalCircuitId, isCircuitId, type CircuitName} from '../../config';
import {TOKEN_EXPLORER} from '../../config/holdingSources';
import {findGiwaAttestationTransaction, findDojangPlaygroundIssuance, getCircuitDisplayName} from '../../utils';
import {proofLogText} from '../../utils/proofLog';

type ProofCompleteRouteProp = RouteProp<ProofStackParamList, 'ProofComplete'>;
type NavigationProp = NativeStackNavigationProp<ProofStackParamList, 'ProofComplete'>;

/*
 * This screen used to carry its own name table, and it disagreed with the
 * other two: `giwa_attestation` was "GIWA KYC" here and "GIWA KYC
 * (Experimental)" in `utils/circuit.ts` and on the generation screen, so what
 * the same proof was called depended on which screen you were looking at. The
 * names now come from `getCircuitDisplayName` — one table, so there is nothing
 * left to disagree with.
 */

export const ProofCompleteScreen: React.FC = () => {
  const { colors: themeColors } = useThemeColors();
  const route = useRoute<ProofCompleteRouteProp>();
  const navigation = useNavigation<NavigationProp>();
  const { t } = useTranslation();

  const params = route.params || {} as any;
  const proofHex = params.proofHex || '0x0000000000000000';
  // No default. This screen states what was just proved, so naming Coinbase KYC
  // for a proof it was never told the type of is a false claim about the
  // result — worse here than on the generation screen, where the same default
  // was removed on 2026-09-04. An empty id shows as unknown instead.
  const circuitId = params.circuitId ?? '';
  const timestamp = params.timestamp || Date.now().toString();
  // Same rule as `circuitId` above: naming Coinbase's verifier and the
  // build's chain for a proof of unknown origin is a false claim about the
  // result. With a known circuit these follow it; without one there is
  // nothing honest to show.
  const verification = params.verification || {
    offChain: null,
    onChain: null,
    verifierContract: isCircuitId(circuitId) ? getVerifierAddressSync(circuitId) : '',
    chainName: isCircuitId(circuitId) ? getNetworkConfigForCircuit(circuitId).name : '',
    explorerUrl: isCircuitId(circuitId) ? getNetworkConfigForCircuit(circuitId).explorerUrl : '',
  };
  const walletAddress = params.walletAddress;
  const historyIdFromParams = params.historyId || null;

  const shortProofHash = proofHex.length > 18
    ? `${proofHex.slice(0, 10)}...${proofHex.slice(-8)}`
    : proofHex;
  const formattedDate = new Date(parseInt(timestamp, 10)).toLocaleString();
  const canonical = canonicalCircuitId(circuitId);
  const circuitName = getCircuitDisplayName(circuitId);

  const [offChainStatus, setOffChainStatus] = useState<'generated' | 'loading' | 'verified' | 'failed'>('generated');
  const [onChainStatus, setOnChainStatus] = useState<'generated' | 'loading' | 'verified' | 'failed'>('generated');

  // Keyed on the canonical id, so a legacy route id and the canonical spelling
  // of the same circuit cannot pick different hooks.
  const isOidcCircuit = canonical === 'oidc_domain_attestation';
  const isGiwaCircuit = canonical === 'giwa_attestation';
  const isDojangCircuit = canonical === 'dojang_playground';
  const isBinanceCircuit = canonical === 'binance_attestation';
  // Both live on GIWA Sepolia, so their link goes to its explorer, not EAS Scan.
  const onGiwaExplorer = isGiwaCircuit || isDojangCircuit;
  let explorerLabel = 'host.proof.complete.viewEASScan';
  if (onGiwaExplorer) explorerLabel = 'host.proof.complete.viewGiwaExplorer';
  if (isBinanceCircuit) explorerLabel = 'host.proof.complete.viewBnbExplorer';
  const kycHook = useCoinbaseKyc();
  const countryHook = useCoinbaseCountry();
  const oidcHook = useOidcDomain();
  const giwaHook = useGiwaKyc();
  const dojangHook = useDojangPlayground();
  const passportHook = useHumanPassport();
  const binanceHook = useBinanceKyc();
  const HOOK_OF_CIRCUIT = {
    coinbase_attestation: kycHook,
    coinbase_country_attestation: countryHook,
    oidc_domain_attestation: oidcHook,
    giwa_attestation: giwaHook,
    dojang_playground: dojangHook,
    human_passport_score: passportHook,
    binance_attestation: binanceHook,
  } satisfies Record<CircuitName, unknown>;
  // Without a known circuit there is no proof cache to verify; on-chain
  // verification refuses below, and the Coinbase hook only fills the slot.
  const activeHook = canonical ? HOOK_OF_CIRCUIT[canonical] : kycHook;
  const {verifyProofOffChain, verifyProofOnChain, resetProofCache} = activeHook;
  const {addLog, getLatestLogs} = useLogs();
  const {showError} = useError();
  // Present only when this attempt keeps its log (Developer Mode + live logs).
  const generationLog = typeof params.proofLog === 'string' ? params.proofLog : null;
  const [logCopied, setLogCopied] = useState(false);
  useEffect(() => {
    if (!logCopied) return;
    const timer = setTimeout(() => setLogCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [logCopied]);

  /** The whole attempt so far: generation, then this screen's verification lines. */
  const attemptLog = (): {log?: string} =>
    generationLog === null ? {} : {log: proofLogText([generationLog, ...getLatestLogs()])};

  const handleCopyLog = () => {
    const {log} = attemptLog();
    if (log === undefined) return;
    try {
      Clipboard.setString(log);
      setLogCopied(true);
    } catch (error) {
      showError('E5001', error instanceof Error ? error.message : String(error));
    }
  };

  const handleCopyProof = () => {
    Clipboard.setString(proofHex);
    Alert.alert(t('host.proof.complete.copiedTitle'), t('host.proof.complete.copiedMessage'));
  };

  const handleVerifyOffChain = async () => {
    setOffChainStatus('loading');
    console.log('[History] Updating off-chain status with ID:', historyIdFromParams);
    try {
      const result = await verifyProofOffChain(addLog);
      const newStatus = result ? 'verified' : 'failed';
      addLog(`[Verify] Off-chain: ${newStatus}`);
      setOffChainStatus(newStatus);
      if (historyIdFromParams) {
        proofHistoryStore.update(historyIdFromParams, {
          offChainStatus: result ? 'verified' : 'failed',
          overallStatus: result ? 'verified' : 'verified_failed',
          ...attemptLog(),
        }).catch(console.error);
      }
    } catch (error) {
      addLog(`[Verify] Off-chain threw: ${error instanceof Error ? error.message : String(error)}`);
      setOffChainStatus('failed');
      if (historyIdFromParams) {
        proofHistoryStore.update(historyIdFromParams, {
          offChainStatus: 'failed',
          overallStatus: 'verified_failed',
          ...attemptLog(),
        }).catch(console.error);
      }
    }
  };

  const handleVerifyOnChain = async () => {
    setOnChainStatus('loading');
    console.log('[History] Updating on-chain status with ID:', historyIdFromParams);
    try {
      // The circuit this screen is reporting on. Without it the check used to
      // look up the Coinbase verifier on the build's default chain, so a proof
      // from a circuit on another chain was tested against another contract
      // and read "failed" while being valid.
      if (!isCircuitId(circuitId)) {
        addLog(`Cannot verify on-chain: this screen was not told which circuit produced the proof (got '${circuitId}')`);
        setOnChainStatus('failed');
        return;
      }
      const result = await verifyProofOnChain(circuitId, addLog);
      const newStatus = result ? 'verified' : 'failed';
      addLog(`[Verify] On-chain: ${newStatus}`);
      setOnChainStatus(newStatus);
      if (historyIdFromParams) {
        proofHistoryStore.update(historyIdFromParams, {
          onChainStatus: result ? 'verified' : 'failed',
          overallStatus: result ? 'verified' : 'verified_failed',
          ...attemptLog(),
        }).catch(console.error);
      }
    } catch (error) {
      addLog(`[Verify] On-chain threw: ${error instanceof Error ? error.message : String(error)}`);
      setOnChainStatus('failed');
      if (historyIdFromParams) {
        proofHistoryStore.update(historyIdFromParams, {
          onChainStatus: 'failed',
          overallStatus: 'verified_failed',
          ...attemptLog(),
        }).catch(console.error);
      }
    }
  };

  const handleViewEASScan = async () => {
    const addr = walletAddress || '';
    if (isBinanceCircuit) {
      // The token lives on BNB Smart Chain mainnet, not on the chain the
      // proof is verified on.
      // Generation already found the issuing transaction; show that one.
      const issuanceTxHash = params.issuanceTxHash;
      navigation.navigate('InAppBrowser', issuanceTxHash
        ? {url: `${TOKEN_EXPLORER}/tx/${issuanceTxHash}`, title: t('host.proof.txTitle')}
        : {url: `${TOKEN_EXPLORER}/address/${addr}`, title: t('host.proof.explorerTitle')});
      return;
    }
    if (isDojangCircuit) {
      // The proof's input is the wallet's own Playground issuance; show it.
      const explorer = getNetworkConfigForCircuit('dojang_playground').explorerUrl;
      try {
        const issuance = await findDojangPlaygroundIssuance(addr, line => console.log(line));
        navigation.navigate('InAppBrowser', {
          url: `${explorer}/tx/${issuance.txHash}`,
          title: t('host.proof.txTitle'),
        });
        return;
      } catch (e) {
        console.warn('[Dojang] issuance lookup failed, showing the address instead:', e);
      }
      navigation.navigate('InAppBrowser', {
        url: `${explorer}/address/${addr}`,
        title: t('host.proof.explorerTitle'),
      });
      return;
    }
    if (isGiwaCircuit) {
      // GIWA has no easscan — link directly to the attestation tx on
      // the explorer pulled from CIRCUIT_NETWORK_OVERRIDES.giwa_attestation
      // so the URL stays in one place if the explorer ever moves.
      const explorer = getNetworkConfigForCircuit('giwa_attestation').explorerUrl;
      try {
        const result = await findGiwaAttestationTransaction(addr);
        if (result?.attestation.txHash) {
          navigation.navigate('InAppBrowser', {
            url: `${explorer}/tx/${result.attestation.txHash}`,
            title: t('host.proof.txTitle'),
          });
          return;
        }
      } catch (e) {
        console.warn('[GIWA] tx lookup failed, falling back to address view:', e);
      }
      navigation.navigate('InAppBrowser', {
        url: `${explorer}/address/${addr}`,
        title: t('host.proof.explorerTitle'),
      });
      return;
    }
    navigation.navigate('InAppBrowser', {
      url: `https://base.easscan.org/address/${addr}`,
      title: 'EAS Scan',
    });
  };

  const handleGenerateAnother = () => {
    resetProofCache();
    // A cold deep link can make generation the first route in this stack.
    // Discard that completed instance instead of popping back to its spent refs.
    navigation.reset({index: 0, routes: [{name: 'CircuitSelection'}]});
  };

  return (
    <SafeAreaView edges={['left', 'right']} style={{flex: 1, backgroundColor: themeColors.background.primary}}>
      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={styles.contentContainer}
        showsVerticalScrollIndicator={false}>
        <View style={styles.successSection}>
          <View style={{width: 80, height: 80, borderRadius: 40, backgroundColor: themeColors.success.background, borderWidth: 3, borderColor: themeColors.success[500], justifyContent: 'center', alignItems: 'center', marginBottom: 24}}>
            <Icon name="check" size="xl" color={themeColors.success[400]} />
          </View>
          <Text style={{fontSize: 28, fontWeight: '700', color: themeColors.text.primary, marginBottom: 8}}>
            {t('host.proof.complete.successTitle')}
          </Text>
          <Text style={{fontSize: 15, color: themeColors.text.secondary, textAlign: 'center', lineHeight: 22}}>
            {t('host.proof.complete.successDescription')}
          </Text>
        </View>

        <Card style={styles.proofHashCard}>
          <View style={styles.proofHashHeader}>
            <Text style={{fontSize: 12, fontWeight: '600', color: themeColors.text.secondary, letterSpacing: 0.5, textTransform: 'uppercase'}}>
              {t('host.proof.complete.proofHashLabel')}
            </Text>
            <TouchableOpacity
              onPress={handleCopyProof}
              style={styles.copyButton}
              activeOpacity={0.7}>
              <Icon name="copy" size="sm" color={themeColors.text.secondary} />
            </TouchableOpacity>
          </View>
          <Text style={{fontSize: 16, fontWeight: '500', color: themeColors.info[400], fontFamily: 'monospace'}}>{shortProofHash}</Text>
        </Card>

        <Card style={styles.detailsCard}>
          <Text style={{fontSize: 14, fontWeight: '600', color: themeColors.text.secondary, letterSpacing: 0.5, textTransform: 'uppercase', marginBottom: 16}}>
            {t('host.proof.complete.proofDetailsLabel')}
          </Text>

          <View style={{flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12}}>
            <Text style={{fontSize: 15, color: themeColors.text.secondary}}>{t('host.proof.complete.offChain')}</Text>
            {offChainStatus === 'generated' ? (
              <TouchableOpacity onPress={handleVerifyOffChain} style={{backgroundColor: themeColors.info[500], paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8}}>
                <Text style={{color: '#FFFFFF', fontSize: 13, fontWeight: '600'}}>{t('host.proof.complete.verifyButton')}</Text>
              </TouchableOpacity>
            ) : offChainStatus === 'loading' ? (
              <ActivityIndicator size="small" color={themeColors.info[400]} />
            ) : (
              <Badge
                variant={offChainStatus === 'verified' ? 'success' : 'error'}
                text={offChainStatus === 'verified' ? t('host.proof.complete.verified') : t('host.proof.complete.failed')}
              />
            )}
          </View>

          <View style={{height: 1, backgroundColor: themeColors.border.primary}} />

          <View style={{flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12}}>
            <Text style={{fontSize: 15, color: themeColors.text.secondary}}>{t('host.proof.complete.onChain')}</Text>
            {onChainStatus === 'generated' ? (
              <TouchableOpacity onPress={handleVerifyOnChain} style={{backgroundColor: themeColors.info[500], paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8}}>
                <Text style={{color: '#FFFFFF', fontSize: 13, fontWeight: '600'}}>{t('host.proof.complete.verifyButton')}</Text>
              </TouchableOpacity>
            ) : onChainStatus === 'loading' ? (
              <ActivityIndicator size="small" color={themeColors.info[400]} />
            ) : (
              <Badge
                variant={onChainStatus === 'verified' ? 'success' : 'error'}
                text={onChainStatus === 'verified' ? t('host.proof.complete.verified') : t('host.proof.complete.failed')}
              />
            )}
          </View>

          <View style={{height: 1, backgroundColor: themeColors.border.primary}} />

          <View style={{flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12}}>
            <Text style={{fontSize: 15, color: themeColors.text.secondary}}>{t('host.proof.complete.verificationChain')}</Text>
            <View style={{flexDirection: 'row', alignItems: 'center'}}>
              <View style={styles.chainBadge}>
                <View style={{width: 8, height: 8, borderRadius: 4, backgroundColor: themeColors.info[500], marginRight: 6}} />
                <Text style={{fontSize: 13, fontWeight: '600', color: themeColors.info[400]}}>{verification.chainName}</Text>
              </View>
            </View>
          </View>

          <View style={{height: 1, backgroundColor: themeColors.border.primary}} />

          <View style={{flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12}}>
            <Text style={{fontSize: 15, color: themeColors.text.secondary}}>{t('host.proof.complete.circuit')}</Text>
            <Text style={{fontSize: 15, fontWeight: '500', color: themeColors.text.primary}}>{circuitName}</Text>
          </View>

          <View style={{height: 1, backgroundColor: themeColors.border.primary}} />

          <View style={{flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12}}>
            <Text style={{fontSize: 15, color: themeColors.text.secondary}}>{t('host.proof.complete.generated')}</Text>
            <Text style={{fontSize: 15, fontWeight: '500', color: themeColors.text.primary}}>{formattedDate}</Text>
          </View>
        </Card>

        <View style={styles.buttonsContainer}>
          {/* OIDC proofs are wallet-less / EAS-less — there is no
              attestation address or tx to show, so hide the explorer
              button entirely. */}
          {!isOidcCircuit && (
            <>
              <Button
                title={t(explorerLabel)}
                onPress={handleViewEASScan}
                variant="secondary"
                size="large"
              />
              <View style={styles.buttonSpacer} />
            </>
          )}
          {generationLog !== null && (
            <>
              <Button
                testID="proof-complete-copy-log"
                title={t('host.proof.complete.copyLog')}
                onPress={handleCopyLog}
                variant="secondary"
                size="large"
              />
              {logCopied && (
                <Text
                  testID="proof-complete-log-copied"
                  accessibilityLiveRegion="polite"
                  style={{fontSize: 13, color: themeColors.success[400], textAlign: 'center', marginTop: 8}}>
                  {t('host.proof.complete.logCopied')}
                </Text>
              )}
              <View style={styles.buttonSpacer} />
            </>
          )}
          <Button
            title={t('host.proof.complete.generateAnother')}
            onPress={handleGenerateAnother}
            variant="ghost"
            size="large"
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  scrollView: {
    flex: 1,
  },
  contentContainer: {
    paddingHorizontal: 16,
    paddingTop: 40,
    paddingBottom: 32,
  },
  successSection: {
    alignItems: 'center',
    marginBottom: 32,
  },
  proofHashCard: {
    marginBottom: 16,
  },
  proofHashHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  copyButton: {
    padding: 4,
  },
  detailsCard: {
    marginBottom: 24,
  },
  chainBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(99, 102, 241, 0.18)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  buttonsContainer: {
    marginTop: 8,
  },
  buttonSpacer: {
    height: 12,
  },
});
