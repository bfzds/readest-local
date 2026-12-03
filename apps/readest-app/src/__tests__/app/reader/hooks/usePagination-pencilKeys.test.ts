import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { HardwarePageTurnerSettings } from '@/types/settings';
import { interceptKeys } from '@/utils/bridge';

// Real deviceStore + eventDispatcher; only the native bridge boundary is
// mocked so we can observe the interceptKeys calls (#5501 pencil gestures
// must not claim media-key interception).
const h = vi.hoisted(() => ({
  appService: { isMobileApp: true } as { isMobileApp: boolean },
  viewSettings: { volumeKeysToFlip: false } as Record<string, unknown> | null,
  viewState: { inited: true } as Record<string, unknown> | null,
  settingsState: {
    settings: { hardwarePageTurner: undefined as HardwarePageTurnerSettings | undefined },
  },
}));

vi.mock('@/utils/bridge', () => ({
  interceptKeys: vi.fn(),
  getScreenBrightness: vi.fn(),
  setScreenBrightness: vi.fn(),
}));
vi.mock('@/hooks/useAndroidBack', () => ({ isNativeAndroid: () => true }));
vi.mock('@/services/tts/TTSSessionManager', () => ({
  ttsSessionManager: { getPlaybackState: () => null },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: h.appService }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: Object.assign(
    () => ({
      getViewSettings: () => h.viewSettings,
      getViewState: () => h.viewState,
      hoveredBookKey: null,
      setHoveredBookKey: vi.fn(),
    }),
    { getState: () => ({ hoveredBookKey: null }) },
  ),
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({ getBookData: () => ({}) }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: Object.assign(
    (selector?: (s: typeof h.settingsState) => unknown) =>
      selector ? selector(h.settingsState) : h.settingsState,
    { getState: () => h.settingsState },
  ),
}));
vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: Object.assign(
    (selector: (s: { sideBarBookKey: string }) => unknown) =>
      selector({ sideBarBookKey: 'book-1' }),
    { getState: () => ({ sideBarBookKey: 'book-1' }) },
  ),
}));

import { eventDispatcher } from '@/utils/event';
import { useDeviceControlStore } from '@/store/deviceStore';
import { usePagination } from '@/app/reader/hooks/usePagination';
import type { FoliateView } from '@/types/view';

const BOOK_KEY = 'book-1';

const PENCIL_TURNER: HardwarePageTurnerSettings = {
  enabled: true,
  bindings: {
    pagePrev: { source: 'native', id: 'PencilSqueeze', label: 'Pencil Squeeze' },
    pageNext: { source: 'native', id: 'PencilDoubleTap', label: 'Pencil Double Tap' },
    sectionPrev: null,
    sectionNext: null,
    refresh: null,
  },
};

const makeView = () => ({
  renderer: { scrolled: false },
  book: { dir: 'ltr' as const },
  next: vi.fn(),
  prev: vi.fn(),
});

const setupWithView = (view: ReturnType<typeof makeView> | null = null) => {
  const viewRef = { current: view as unknown as FoliateView | null };
  const containerRef = { current: null };
  return renderHook(() => usePagination(BOOK_KEY, viewRef, containerRef));
};

const pressNativeKey = async (keyName: string) => {
  await act(async () => {
    await eventDispatcher.dispatch('native-key-down', { keyName });
  });
};

beforeEach(() => {
  useDeviceControlStore.setState({
    volumeKeysIntercepted: false,
    volumeKeysInterceptionCount: 0,
    pageTurnerKeysIntercepted: false,
    pageTurnerKeysInterceptionCount: 0,
  });
  vi.clearAllMocks();
  delete window.onNativeKeyDown;
  h.appService = { isMobileApp: true };
  h.viewSettings = { volumeKeysToFlip: false };
  h.viewState = { inited: true };
  h.settingsState.settings.hardwarePageTurner = undefined;
});

afterEach(() => {
  cleanup();
});

describe('usePagination Apple Pencil bindings (#5501)', () => {
  test('a bound pencil double tap turns to the next page', async () => {
    h.settingsState.settings.hardwarePageTurner = PENCIL_TURNER;
    const view = makeView();
    setupWithView(view);

    await pressNativeKey('PencilDoubleTap');

    expect(view.next).toHaveBeenCalled();
    expect(view.prev).not.toHaveBeenCalled();
  });

  test('a bound pencil squeeze turns to the previous page', async () => {
    h.settingsState.settings.hardwarePageTurner = PENCIL_TURNER;
    const view = makeView();
    setupWithView(view);

    await pressNativeKey('PencilSqueeze');

    expect(view.prev).toHaveBeenCalled();
  });
});

describe('Android hardware keys in the reader', () => {
  test('volume pages once, returns to system volume during speech, and releases on exit', async () => {
    h.viewSettings = { volumeKeysToFlip: true };
    const view = makeView();
    const { unmount } = setupWithView(view);
    expect(interceptKeys).toHaveBeenCalledWith({ volumeKeys: true });
    await pressNativeKey('VolumeDown');
    expect(view.next).toHaveBeenCalledTimes(1);

    await act(() =>
      eventDispatcher.dispatch('tts-playback-state', { bookKey: BOOK_KEY, state: 'playing' }),
    );
    expect(interceptKeys).toHaveBeenLastCalledWith({ volumeKeys: false });
    await pressNativeKey('VolumeDown');
    expect(view.next).toHaveBeenCalledTimes(1);
    await act(() =>
      eventDispatcher.dispatch('tts-playback-state', { bookKey: BOOK_KEY, state: 'paused' }),
    );
    expect(interceptKeys).toHaveBeenLastCalledWith({ volumeKeys: true });
    unmount();
    expect(interceptKeys).toHaveBeenLastCalledWith({ volumeKeys: false });
  });

  test('intercepts media buttons only while a media binding is enabled', async () => {
    h.settingsState.settings.hardwarePageTurner = PENCIL_TURNER;
    const view = makeView();
    const { rerender } = setupWithView(view);
    expect(interceptKeys).not.toHaveBeenCalled();
    h.settingsState.settings.hardwarePageTurner = {
      enabled: true,
      bindings: {
        ...PENCIL_TURNER.bindings,
        pageNext: { source: 'native', id: 'MediaNext', label: 'Next' },
      },
    };
    rerender();
    expect(interceptKeys).toHaveBeenLastCalledWith({ pageTurnerKeys: true });
    await pressNativeKey('MediaNext');
    expect(view.next).toHaveBeenCalledTimes(1);
    h.settingsState.settings.hardwarePageTurner = {
      ...h.settingsState.settings.hardwarePageTurner,
      enabled: false,
    };
    rerender();
    expect(interceptKeys).toHaveBeenLastCalledWith({ pageTurnerKeys: false });
    await pressNativeKey('MediaNext');
    expect(view.next).toHaveBeenCalledTimes(1);
  });
});
