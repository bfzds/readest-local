import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import Reader from '@/app/reader/components/Reader';
import { eventDispatcher } from '@/utils/event';
import { pushEscapeHandler, popEscapeHandler } from '@/app/reader/utils/escapeStack';

const h = vi.hoisted(() => ({
  back: (() => {}) as () => void,
  router: { replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({ useRouter: () => h.router }));
vi.mock('@/hooks/useAndroidBack', () => ({
  useAndroidBack: (cb: () => void) => {
    h.back = cb;
  },
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: vi.fn() }));
vi.mock('@/hooks/useLibrary', () => ({ useLibrary: () => ({ libraryLoaded: false }) }));
vi.mock('@/store/themeStore', () => ({ useThemeStore: () => ({}) }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings: {} }) }));
vi.mock('@/hooks/useScreenWakeLock', () => ({ useScreenWakeLock: vi.fn() }));
vi.mock('@/app/reader/hooks/useScreenBrightness', () => ({ useScreenBrightness: vi.fn() }));
vi.mock('@/utils/open', () => ({ interceptWindowOpen: vi.fn() }));
vi.mock('@/styles/fonts', () => ({ mountAdditionalFonts: vi.fn() }));
vi.mock('@/utils/time', () => ({ initDayjs: vi.fn() }));
vi.mock('@/app/reader/components/ReaderContent', () => ({ default: () => null }));
vi.mock('@/components/AboutWindow', () => ({ AboutWindow: () => null }));
vi.mock('@/components/Toast', () => ({ Toast: () => null }));
vi.mock('@/components/KeyboardShortcutsHelp', () => ({ KeyboardShortcutsHelp: () => null }));
vi.mock('@/app/reader/components/ProofreadRules', () => ({ ProofreadRulesManager: () => null }));
vi.mock('@/app/reader/components/FontSizeOverlay', () => ({ default: () => null }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: { getState: () => ({ hoveredBookKey: '' }) },
}));

afterEach(() => {
  cleanup();
  popEscapeHandler('editor');
  sessionStorage.clear();
  vi.restoreAllMocks();
});

test('Back closes the current panel, then returns once to the originating library query', () => {
  sessionStorage.setItem('lastLibraryParams', 'group=abc&search=test');
  const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
  const close = vi.fn(() => {
    popEscapeHandler('editor');
  });
  render(<Reader />);
  pushEscapeHandler('editor', close);
  h.back();
  expect(close).toHaveBeenCalledOnce();
  expect(dispatch).not.toHaveBeenCalledWith('close-reader');
  expect(h.router.replace).not.toHaveBeenCalled();
  h.back();
  expect(dispatch).toHaveBeenCalledWith('close-reader');
  expect(h.router.replace).toHaveBeenCalledExactlyOnceWith(
    '/library?group=abc&search=test',
    undefined,
  );
});
