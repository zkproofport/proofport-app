import React, {useState, useCallback, useRef} from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  Linking,
  Platform,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {
  Camera,
  useCameraDevice,
  useCameraPermission,
  useCodeScanner,
} from 'react-native-vision-camera';
import {useNavigation, useFocusEffect} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {useTranslation} from 'react-i18next';
import {triggerDeepLink} from '../../utils/deepLinkBridge';
import {useThemeColors} from '../../context';
import type {ScanStackParamList} from '../../navigation/types';

type ScanNavigation = NativeStackNavigationProp<ScanStackParamList>;

const QRScanScreen: React.FC = () => {
  const {t} = useTranslation();
  const {colors: themeColors} = useThemeColors();
  const {hasPermission, requestPermission} = useCameraPermission();
  const device = useCameraDevice('back');
  const [isActive, setIsActive] = useState(true);
  const [scannedData, setScannedData] = useState<string | null>(null);
  // The camera reports the same code on every frame, and several frames can
  // arrive before `scannedData` re-renders into the callback. A ref locks on
  // the first one; state alone let one QR become several requests.
  const handled = useRef(false);
  const navigation = useNavigation<ScanNavigation>();

  useFocusEffect(
    useCallback(() => {
      setIsActive(true);
      setScannedData(null);
      handled.current = false;
      return () => {
        setIsActive(false);
      };
    }, []),
  );

  const codeScanner = useCodeScanner({
    codeTypes: ['qr'],
    onCodeScanned: (codes) => {
      if (codes.length > 0 && codes[0].value && !handled.current) {
        handled.current = true;
        const value = codes[0].value;
        setScannedData(value);
        setIsActive(false);

        if (value.startsWith('zkproofport://')) {
          // Pass URL directly to App.tsx's handleDeepLink via bridge (no URL mangling)
          // This shows the confirmation modal, same flow as mobile deep link
          if (navigation.canGoBack()) {
            navigation.goBack();
          }
          setTimeout(() => {
            // 'scan': the requester is on whatever screen we just read this
            // code off — another machine. Nothing on this device is waiting
            // behind us, so the completion screen is where the user stays.
            triggerDeepLink(value, 'scan');
          }, 300);
        } else if (value.startsWith('http://') || value.startsWith('https://')) {
          Alert.alert(
            t('host.scan.linkScannedTitle'),
            value,
            [
              {
                text: t('host.scan.openInBrowser'),
                onPress: () => {
                  // Open http(s) URLs inside in-app WebView, not Safari.
                  navigation.navigate('InAppBrowser', {url: value});
                  resetScanner();
                },
              },
              {
                text: t('common.cancel'),
                style: 'cancel',
                onPress: resetScanner,
              },
            ],
          );
        } else {
          Alert.alert(
            t('host.scan.qrScannedTitle'),
            value,
            [
              {
                text: t('common.ok'),
                onPress: resetScanner,
              },
            ],
          );
        }
      }
    },
  });

  const resetScanner = () => {
    handled.current = false;
    setScannedData(null);
    setIsActive(true);
  };

  const handleRequestPermission = async () => {
    const granted = await requestPermission();
    if (!granted) {
      Alert.alert(
        t('host.scan.permissionAlertTitle'),
        t('host.scan.permissionAlertText'),
        [
          {text: t('common.cancel'), style: 'cancel'},
          {text: t('host.scan.openSettings'), onPress: () => Linking.openSettings()},
        ],
      );
    }
  };

  if (!hasPermission) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, {backgroundColor: themeColors.background.primary}]}>
        <View style={styles.permissionContainer}>
          <Text style={styles.permissionIcon}>📷</Text>
          <Text style={[styles.permissionTitle, {color: themeColors.text.primary}]}>{t('host.scan.permissionTitle')}</Text>
          <Text style={[styles.permissionText, {color: themeColors.text.secondary}]}>
            {t('host.scan.permissionText')}
          </Text>
          <TouchableOpacity
            style={[styles.permissionButton, {backgroundColor: themeColors.info[500]}]}
            onPress={handleRequestPermission}
            activeOpacity={0.8}>
            <Text style={[styles.permissionButtonText, {color: themeColors.text.primary}]}>{t('host.scan.permissionButton')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  if (!device) {
    return (
      <SafeAreaView edges={['top', 'left', 'right']} style={[styles.container, {backgroundColor: themeColors.background.primary}]}>
        <View style={styles.permissionContainer}>
          <Text style={[styles.permissionTitle, {color: themeColors.text.primary}]}>{t('host.scan.noCameraTitle')}</Text>
          <Text style={[styles.permissionText, {color: themeColors.text.secondary}]}>
            {t('host.scan.noCameraText')}
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <View style={styles.cameraContainer}>
      <Camera
        style={StyleSheet.absoluteFill}
        device={device}
        isActive={isActive}
        codeScanner={codeScanner}
        {...(Platform.OS === 'android' && {photo: true})}
      />
      <SafeAreaView edges={['top', 'left', 'right']} style={styles.overlay}>
        <Text style={[styles.overlayTitle, {color: themeColors.text.primary}]}>{t('host.scan.overlayTitle')}</Text>
        <View style={styles.scanFrame}>
          <View style={[styles.corner, styles.cornerTL, {borderColor: themeColors.info[500]}]} />
          <View style={[styles.corner, styles.cornerTR, {borderColor: themeColors.info[500]}]} />
          <View style={[styles.corner, styles.cornerBL, {borderColor: themeColors.info[500]}]} />
          <View style={[styles.corner, styles.cornerBR, {borderColor: themeColors.info[500]}]} />
        </View>
        <Text style={styles.overlayHint}>
          {t('host.scan.overlayHint')}
        </Text>
      </SafeAreaView>
    </View>
  );
};

const FRAME_SIZE = 250;
const CORNER_SIZE = 30;
const CORNER_WIDTH = 4;

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  cameraContainer: {
    flex: 1,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
  },
  overlayTitle: {
    fontSize: 20,
    fontWeight: '600',
    marginBottom: 32,
  },
  scanFrame: {
    width: FRAME_SIZE,
    height: FRAME_SIZE,
    position: 'relative',
  },
  corner: {
    position: 'absolute',
    width: CORNER_SIZE,
    height: CORNER_SIZE,
  },
  cornerTL: {
    top: 0,
    left: 0,
    borderTopWidth: CORNER_WIDTH,
    borderLeftWidth: CORNER_WIDTH,
    borderTopLeftRadius: 8,
  },
  cornerTR: {
    top: 0,
    right: 0,
    borderTopWidth: CORNER_WIDTH,
    borderRightWidth: CORNER_WIDTH,
    borderTopRightRadius: 8,
  },
  cornerBL: {
    bottom: 0,
    left: 0,
    borderBottomWidth: CORNER_WIDTH,
    borderLeftWidth: CORNER_WIDTH,
    borderBottomLeftRadius: 8,
  },
  cornerBR: {
    bottom: 0,
    right: 0,
    borderBottomWidth: CORNER_WIDTH,
    borderRightWidth: CORNER_WIDTH,
    borderBottomRightRadius: 8,
  },
  overlayHint: {
    fontSize: 14,
    color: 'rgba(255, 255, 255, 0.7)',
    textAlign: 'center',
    marginTop: 32,
    lineHeight: 20,
  },
  permissionContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  permissionIcon: {
    fontSize: 48,
    marginBottom: 16,
  },
  permissionTitle: {
    fontSize: 20,
    fontWeight: '600',
    marginBottom: 8,
  },
  permissionText: {
    fontSize: 15,
    textAlign: 'center',
    marginBottom: 24,
    lineHeight: 22,
  },
  permissionButton: {
    paddingHorizontal: 32,
    paddingVertical: 14,
    borderRadius: 12,
  },
  permissionButtonText: {
    fontSize: 16,
    fontWeight: '600',
  },
});

export default QRScanScreen;
