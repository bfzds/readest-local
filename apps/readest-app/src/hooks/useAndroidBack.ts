import { useEffect, useRef } from 'react';
import { isTauriAppPlatform } from '@/services/environment';
import { useDeviceControlStore } from '@/store/deviceStore';
import { eventDispatcher } from '@/utils/event';

export const isNativeAndroid = () =>
  typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent) && isTauriAppPlatform();

/** Overlays get the first chance to consume Back, even when the page mounts later. */
export const useAndroidBack = (
  onBack: (() => boolean | void) | undefined,
  enabled = true,
  fallback = false,
) => {
  const callback = useRef(onBack);
  callback.current = onBack;
  const active = enabled && !!onBack;
  useEffect(() => {
    if (!active || !isNativeAndroid()) return;
    const handle = (event: CustomEvent) =>
      event.detail.keyName === 'Back' && !!callback.current && callback.current() !== false;
    const device = useDeviceControlStore.getState();
    eventDispatcher.onSync('native-key-down', handle, fallback);
    device.acquireBackKeyInterception();
    return () => {
      eventDispatcher.offSync('native-key-down', handle);
      device.releaseBackKeyInterception();
    };
  }, [active, fallback]);
};
