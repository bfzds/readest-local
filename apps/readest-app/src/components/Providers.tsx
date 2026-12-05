'use client';

import '@/utils/polyfill';
import i18n from '@/i18n/i18n';
import { useEffect } from 'react';
import { IconContext } from 'react-icons';
import { useEnv } from '@/context/EnvContext';
import { initSystemThemeListener, loadDataTheme } from '@/store/themeStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useCustomTextureStore } from '@/store/customTextureStore';
import { useSafeAreaInsets } from '@/hooks/useSafeAreaInsets';
import { useMouseNavigation } from '@/hooks/useMouseNavigation';
import { useSuppressDefaultContextMenu } from '@/hooks/useSuppressDefaultContextMenu';
import { useSettingsSync } from '@/hooks/useSettingsSync';
import { useDefaultIconSize } from '@/hooks/useResponsiveSize';
import { useBackgroundTexture } from '@/hooks/useBackgroundTexture';
import { useEinkMode } from '@/hooks/useEinkMode';
import { getLocale } from '@/utils/misc';
import { getDirFromUILanguage } from '@/utils/rtl';
import { startMainWindowHeartbeat } from '@/utils/mainWindowHeartbeat';
import { getAndroidPatchedViewportContent } from '@/utils/viewport';
import { getLibraryViewSettings } from '@/helpers/settings';
import { DropdownProvider } from '@/context/DropdownContext';
import { CommandPaletteProvider, CommandPalette } from '@/components/command-palette';
import AtmosphereOverlay from '@/components/AtmosphereOverlay';
import AppLockScreen from '@/components/AppLockScreen';
import AppLockDialog from '@/components/settings/AppLockDialog';
import { useAppLockStore } from '@/store/appLockStore';
import { addPluginListener } from '@tauri-apps/api/core';
import { useRouter } from 'next/navigation';
import { enqueueSharedBooks, setSharedBookNavigation } from '@/helpers/androidSharedBooks';
import BookOpeningStatus from './BookOpeningStatus';

const Providers = ({ children }: { children: React.ReactNode }) => {
  const { envConfig, appService } = useEnv();
  const router = useRouter();
  useEffect(() => {
    if (appService?.appPlatform !== 'tauri' || appService.osPlatform !== 'android') return;
    setSharedBookNavigation((id) => router.replace(`/library?shared=${id}`));
    const listener = addPluginListener('native-bridge', 'shared-intent', enqueueSharedBooks);
    listener.catch((error) => console.warn('Cannot listen for shared books', error));
    return () => {
      setSharedBookNavigation();
      void listener.then((subscription) => subscription.unregister()).catch(console.warn);
    };
  }, [appService, router]);
  const { applyUILanguage } = useSettingsStore();
  const { applyBackgroundTexture } = useBackgroundTexture();
  const { applyEinkMode } = useEinkMode();
  const {
    isInitialized: isLockInitialized,
    isUnlocked,
    initialize: initializeAppLock,
  } = useAppLockStore();
  const iconSize = useDefaultIconSize();
  useSafeAreaInsets(); // Initialize safe area insets
  useMouseNavigation(); // Mouse side-button (back/forward) navigation
  // Dead-man switch for the main window: while this webview is alive it emits
  // `main-window-alive`; the Rust watchdog (lib.rs) re-enables native
  // decorations when the heartbeats stop (white screen / load failure).
  useEffect(() => startMainWindowHeartbeat(), []);
  useSuppressDefaultContextMenu(); // Hide WebView2's browser context menu on non-editable areas
  useSettingsSync(); // Adopt global settings broadcast by other windows (#4580)

  useEffect(() => {
    const handlerLanguageChanged = (lng: string) => {
      document.documentElement.lang = lng;
      // Set RTL class on document for targeted styling without affecting layout
      const dir = getDirFromUILanguage();
      if (dir === 'rtl') {
        document.documentElement.classList.add('ui-rtl');
      } else {
        document.documentElement.classList.remove('ui-rtl');
      }
    };

    const locale = getLocale();
    handlerLanguageChanged(locale);
    i18n.on('languageChanged', handlerLanguageChanged);
    return () => {
      i18n.off('languageChanged', handlerLanguageChanged);
    };
  }, []);

  useEffect(() => {
    loadDataTheme();
    if (appService) {
      initSystemThemeListener(appService);
      appService.loadSettings().then(async (settings) => {
        const globalViewSettings = settings.globalViewSettings;
        applyUILanguage(globalViewSettings.uiLanguage);
        // Seed the customTextureStore with the disk-loaded textures (preserving
        // their saved ids) so the boot-time applyBackgroundTexture below can
        // resolve a custom textureId. Without this, the store is empty until
        // ThemePanel or the replica-pull seed runs — and the in-hook addTexture
        // fallback re-derives the id from name, which mismatches whenever the
        // saved id wasn't computed from the current name (legacy imports,
        // cross-device sync, name-based id collisions).
        if (settings.customTextures?.length) {
          useCustomTextureStore.getState().setTextures(settings.customTextures);
        }
        // The app boots onto the library, so apply the library background
        // (which inherits the reader/global texture until decoupled). The
        // reader re-applies its own texture when a book opens (issue #4743).
        applyBackgroundTexture(envConfig, getLibraryViewSettings(settings));
        if (globalViewSettings.isEink) {
          applyEinkMode(true);
        }
        // Initialize the app-lock gate from on-disk settings. Until
        // this runs, the gate renders nothing — guarantees the
        // library can't flash on screen before the lock screen does.
        initializeAppLock({
          enabled: !!settings.pinCodeEnabled,
          hash: settings.pinCodeHash,
          salt: settings.pinCodeSalt,
          biometricUnlockEnabled: !!settings.biometricUnlockEnabled,
        });
      });
    }
  }, [
    envConfig,
    appService,
    applyUILanguage,
    applyBackgroundTexture,
    applyEinkMode,
    initializeAppLock,
  ]);

  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    if (!meta) return;
    const updated = getAndroidPatchedViewportContent(navigator.userAgent, meta.content);
    if (updated) meta.content = updated;
  }, []);

  // Make sure appService is available in all children components
  if (!appService) return;

  // App-lock gate. While the lock store is uninitialized we render
  // nothing — without this guard the library would flash on screen
  // for a few hundred ms before `loadSettings` resolved and let the
  // lock store decide whether to lock.
  const showAppLockScreen = isLockInitialized && !isUnlocked;
  const appShellHidden = !isLockInitialized || !isUnlocked;

  return (
    <IconContext.Provider value={{ size: `${iconSize}px` }}>
      <DropdownProvider>
        <CommandPaletteProvider>
          <div
            aria-hidden={appShellHidden}
            style={appShellHidden ? { display: 'none' } : undefined}
          >
            {children}
            <BookOpeningStatus />
            <CommandPalette />
            <AtmosphereOverlay />
          </div>
          <AppLockDialog />
          {showAppLockScreen && <AppLockScreen />}
        </CommandPaletteProvider>
      </DropdownProvider>
    </IconContext.Provider>
  );
};

export default Providers;
