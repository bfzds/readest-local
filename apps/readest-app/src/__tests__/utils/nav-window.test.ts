import { describe, test, expect, vi, beforeEach } from 'vitest';
import type { AppService } from '@/types/system';

const webviewWindowCtor = vi.fn();
const showWindow = vi.fn(async () => {});
const focusWindow = vi.fn(async () => {});
let creationError: string | null = null;

vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    constructor(label: string, options: Record<string, unknown>) {
      webviewWindowCtor(label, options);
    }
    async once(event: string, handler: (value?: unknown) => void) {
      if (event === 'tauri://created' && creationError === null) handler();
      if (event === 'tauri://error' && creationError !== null) {
        handler({ payload: creationError });
      }
    }
    show = showWindow;
    setFocus = focusWindow;
    static getByLabel() {
      // No reused window: the showReaderWindow tests exercise the create path.
      return null;
    }
  },
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    label: 'main',
    innerSize: async () => ({ width: 1600, height: 1000 }),
    scaleFactor: async () => 1,
  }),
  ScrollBarStyle: {},
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => true,
}));

import { showReaderWindow } from '@/utils/nav';

const makeAppService = (os: 'macos' | 'windows' | 'linux'): AppService =>
  ({
    isMacOSApp: os === 'macos',
    isWindowsApp: os === 'windows',
    isLinuxApp: os === 'linux',
    osPlatform: os,
  }) as unknown as AppService;

// Regression (#3682): reader/extra windows opened via nav.ts must also be
// opaque on Linux — a transparent WebKitGTK window goes invisible when the web
// process is busy. Only macOS (native decorations) stays non-transparent by
// design; Windows keeps its existing behavior.
describe('nav.ts window transparency', () => {
  beforeEach(() => {
    webviewWindowCtor.mockClear();
    showWindow.mockClear();
    focusWindow.mockClear();
    creationError = null;
  });

  test('Linux reader window is not transparent', async () => {
    await showReaderWindow(makeAppService('linux'), ['book-1']);
    expect(webviewWindowCtor).toHaveBeenCalledTimes(1);
    expect(showWindow).toHaveBeenCalledTimes(1);
    expect(focusWindow).toHaveBeenCalledTimes(1);
    const options = webviewWindowCtor.mock.calls[0]![1] as Record<string, unknown>;
    expect(options['transparent']).toBe(false);
  });

  test('macOS reader window is not transparent (native decorations)', async () => {
    await showReaderWindow(makeAppService('macos'), ['book-1']);
    const options = webviewWindowCtor.mock.calls[0]![1] as Record<string, unknown>;
    expect(options['transparent']).toBe(false);
  });

  test('reader window creation failures reach the caller', async () => {
    creationError = 'webview creation failed';
    await expect(showReaderWindow(makeAppService('windows'), ['book-1'])).rejects.toThrow(
      'webview creation failed',
    );
  });
});
