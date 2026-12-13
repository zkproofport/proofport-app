import React, {useEffect, useRef} from 'react';
import {Modal, View, Text, StyleSheet, TouchableOpacity, Platform} from 'react-native';
import {useTranslation} from 'react-i18next';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useError} from '../context/ErrorContext';
import {finishErrorDismissal} from '../utils/errorBridge';
import type {AppError} from '../constants/errorCodes';

export const ErrorModal: React.FC = () => {
  const {error, clearError} = useError();
  const {t} = useTranslation();
  // A bottom sheet: with edge-to-edge it reaches behind the Android navigation
  // bar, so its padding includes the bar (see components/ui/molecules/Select.tsx).
  const bottomInset = useSafeAreaInsets().bottom;

  /*
   * ALWAYS MOUNTED; `visible` TOGGLES.
   *
   * It used to return null once the error cleared, so the native sheet was
   * torn down rather than dismissed and its `onDismiss` could never fire —
   * which is the only moment UIKit can present the next modal (the wallet
   * picker, 2026-12-13). The last error stays as the content while it slides
   * out, so the sheet does not go blank on its way down.
   */
  const lastErrorRef = useRef<AppError | null>(null);
  if (error) lastErrorRef.current = error;
  const shown = error ?? lastErrorRef.current;

  // React Native has `onDismiss` on iOS only. Elsewhere the sheet is a dialog
  // that is gone once the render hiding it has committed, which is this effect.
  useEffect(() => {
    if (!error && Platform.OS !== 'ios') finishErrorDismissal();
  }, [error]);

  if (!shown) {
    return <Modal visible={false} transparent={true} onDismiss={finishErrorDismissal} />;
  }

  /*
   * TRANSLATED BY CODE, not by the words the registry happens to hold.
   *
   * Every error reaches this modal through `showError(code)`, so the title and
   * description always come from `errorCodes.ts` — a caller never supplies its
   * own. Looking the code up is therefore exact. The registry's English stays
   * as the fallback so a code added without a translation still reads as an
   * error rather than as a missing key.
   */
  const title = t(`host.errors.${shown.code}.title`, {defaultValue: shown.title});
  const description = t(`host.errors.${shown.code}.description`, {
    defaultValue: shown.description,
  });

  return (
    <Modal
      visible={!!error}
      animationType="slide"
      transparent={true}
      onDismiss={finishErrorDismissal}
      onRequestClose={clearError}>
      <View style={styles.overlay}>
        <View style={[styles.container, {paddingBottom: Math.max(24, bottomInset + 16)}]}>
          {/* Error Icon */}
          <View style={styles.iconContainer}>
            <View style={styles.errorCircle}>
              <Text style={styles.errorIcon}>!</Text>
            </View>
          </View>

          {/* Error Title */}
          <Text style={styles.title}>{title}</Text>

          {/* Error Description */}
          <Text style={styles.description}>{description}</Text>

          {/* Technical Details (for developers) */}
          {shown.details && (
            <View style={styles.detailsBox}>
              <Text style={styles.detailsText}>{shown.details}</Text>
            </View>
          )}

          {/* Error Code */}
          <Text style={styles.errorCode}>{t('host.errors.codeLine', {code: shown.code})}</Text>

          {/* Dismiss Button */}
          <TouchableOpacity style={styles.button} onPress={clearError}>
            <Text style={styles.buttonText}>{t('common.ok')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'flex-end',
  },
  container: {
    backgroundColor: '#1e293b',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    alignItems: 'center',
  },
  iconContainer: {
    marginBottom: 16,
  },
  errorCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: 'rgba(239, 68, 68, 0.15)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#EF4444',
  },
  errorIcon: {
    fontSize: 28,
    fontWeight: '700',
    color: '#EF4444',
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: '#f1f5f9',
    marginBottom: 8,
    textAlign: 'center',
  },
  description: {
    fontSize: 15,
    color: '#94a3b8',
    lineHeight: 22,
    textAlign: 'center',
    marginBottom: 16,
    paddingHorizontal: 16,
  },
  detailsBox: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    padding: 12,
    marginBottom: 16,
    width: '100%',
  },
  detailsText: {
    fontSize: 13,
    fontFamily: 'monospace',
    color: '#94a3b8',
    lineHeight: 18,
  },
  errorCode: {
    fontSize: 12,
    fontFamily: 'monospace',
    color: '#64748b',
    marginBottom: 20,
  },
  button: {
    backgroundColor: '#334155',
    paddingVertical: 14,
    paddingHorizontal: 48,
    borderRadius: 12,
    width: '100%',
    alignItems: 'center',
  },
  buttonText: {
    color: '#f1f5f9',
    fontSize: 16,
    fontWeight: '600',
  },
});

export default ErrorModal;
