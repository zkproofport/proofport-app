import {useLayoutEffect} from 'react';
import {useAppKitState} from '@reown/appkit-react-native';
import {walletPickerOpenChanged} from '../utils/errorBridge';

/**
 * Tells the error bridge whether the AppKit wallet picker is up, so an error
 * raised meanwhile waits for it instead of being presented over it (one
 * native modal at a time; see `errorBridge.ts`). Mounted inside
 * `AppKitProvider`, which the ErrorProvider sits outside of.
 *
 * A layout effect: it runs in the commit that saw `isOpen` change, before the
 * picker's own sheet asks for its native modal (that happens in a later
 * effect inside AppKit), so an error raised after this commit already waits.
 */
export function WalletPickerPresence() {
  const {isOpen} = useAppKitState();
  useLayoutEffect(() => {
    walletPickerOpenChanged(isOpen);
  }, [isOpen]);
  // Unmounted with the tree (update screen, reset): the picker goes with it.
  useLayoutEffect(() => () => walletPickerOpenChanged(false), []);
  return null;
}
