import { describe, test, expect, beforeEach, vi } from 'vitest';

// ── Module mocks ─────────────────────────────────────────────────────
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn().mockReturnValue({
    label: 'main',
    close: vi.fn(),
    innerSize: vi.fn().mockResolvedValue({ width: 1600, height: 1000 }),
    scaleFactor: vi.fn().mockResolvedValue(1),
  }),
}));

const windowEvents = vi.hoisted(() => ({ creationError: false }));
vi.mock('@tauri-apps/api/webviewWindow', () => {
  const mockOnce = vi.fn(async (event: string, fn: (e?: { payload: string }) => void) => {
    if (!windowEvents.creationError && event === 'tauri://created') fn();
    if (windowEvents.creationError && event === 'tauri://error')
      fn({ payload: 'window unavailable' });
  });
  const ctor = vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this['once'] = mockOnce;
    this['show'] = vi.fn().mockResolvedValue(undefined);
    this['setFocus'] = vi.fn().mockResolvedValue(undefined);
  }) as unknown as { getByLabel: ReturnType<typeof vi.fn> };
  ctor.getByLabel = vi.fn();
  return { WebviewWindow: ctor };
});

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: vi.fn().mockReturnValue(false),
}));

vi.mock('@/services/constants', () => ({
  BOOK_IDS_SEPARATOR: '+',
}));

vi.mock('@tauri-apps/api/event', () => ({
  emitTo: vi.fn().mockResolvedValue(undefined),
}));

import { redirect } from 'next/navigation';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { emitTo } from '@tauri-apps/api/event';
import { isTauriAppPlatform } from '@/services/environment';
import {
  navigateToReader,
  navigateToLogin,
  navigateToProfile,
  navigateToLibrary,
  navigateToResetPassword,
  navigateToUpdatePassword,
  redirectToLibrary,
  showReaderWindow,
  showLibraryWindow,
  ensureMainLibraryWindow,
  closeReaderWindowOrGoToLibrary,
} from '@/utils/nav';

const WebviewWindowCtor = WebviewWindow as unknown as { getByLabel: ReturnType<typeof vi.fn> };

// ── Helpers ──────────────────────────────────────────────────────────
function mockRouter() {
  return {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  };
}

function makeAppService(isMacOS = false) {
  return { isMacOSApp: isMacOS } as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  windowEvents.creationError = false;

  // Reset default environment mock returns
  vi.mocked(isTauriAppPlatform).mockReturnValue(false);

  // Reset getCurrentWindow default
  vi.mocked(getCurrentWindow).mockReturnValue({
    label: 'main',
    close: vi.fn(),
    innerSize: vi.fn().mockResolvedValue({ width: 1600, height: 1000 }),
    scaleFactor: vi.fn().mockResolvedValue(1),
  } as unknown as ReturnType<typeof getCurrentWindow>);

  // Reset window.location
  Object.defineProperty(window, 'location', {
    value: { pathname: '/library', search: '?q=test' },
    writable: true,
  });

  // Reset sessionStorage
  sessionStorage.clear();
});

// ── Tests ────────────────────────────────────────────────────────────
describe('navigateToReader', () => {
  test('navigates to /reader with ids param for non-web platform', () => {
    const router = mockRouter();
    navigateToReader(router, ['book1', 'book2']);

    expect(router.replace).toHaveBeenCalledTimes(1);
    const url = router.replace.mock.calls[0]![0] as string;
    expect(url).toContain('/reader?');
    expect(url).toContain('ids=book1%2Bbook2');
  });

  test('joins multiple book IDs with + separator', () => {
    const router = mockRouter();
    navigateToReader(router, ['a', 'b', 'c']);

    const url = router.replace.mock.calls[0]![0] as string;
    expect(url).toContain('ids=a%2Bb%2Bc');
  });

  test('appends additional query params for non-web platform', () => {
    const router = mockRouter();
    navigateToReader(router, ['book1'], 'view=scroll');

    const url = router.replace.mock.calls[0]![0] as string;
    expect(url).toContain('view=scroll');
    expect(url).toContain('ids=book1');
  });

  test('passes navOptions through', () => {
    const router = mockRouter();
    navigateToReader(router, ['book1'], undefined, { scroll: false });

    expect(router.replace).toHaveBeenCalledWith(expect.stringContaining('/reader'), {
      scroll: false,
    });
  });
});

describe('navigateToLogin', () => {
  test('navigates to /auth with redirect from current path', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/library', search: '?q=test' },
      writable: true,
    });

    const router = mockRouter();
    navigateToLogin(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toContain('/auth?redirect=');
    expect(url).toContain(encodeURIComponent('/library?q=test'));
  });

  test('uses / as redirect when already on /auth', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/auth', search: '' },
      writable: true,
    });

    const router = mockRouter();
    navigateToLogin(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toBe('/auth?redirect=%2F');
  });
});

describe('navigateToProfile', () => {
  test('navigates to /user', () => {
    const router = mockRouter();
    navigateToProfile(router);

    expect(router.push).toHaveBeenCalledWith('/user');
  });
});

describe('navigateToLibrary', () => {
  test('replaces to /library without params by default', () => {
    const router = mockRouter();
    navigateToLibrary(router);

    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
  });

  test('replaces to /library with query params', () => {
    const router = mockRouter();
    navigateToLibrary(router, 'sort=title');

    expect(router.replace).toHaveBeenCalledWith('/library?sort=title', undefined);
  });

  test('passes navOptions through', () => {
    const router = mockRouter();
    navigateToLibrary(router, undefined, { scroll: false });

    expect(router.replace).toHaveBeenCalledWith('/library', { scroll: false });
  });

  test('uses lastLibraryParams from sessionStorage when navBack=true', () => {
    sessionStorage.setItem('lastLibraryParams', 'sort=author&view=list');

    const router = mockRouter();
    navigateToLibrary(router, undefined, undefined, true);

    expect(router.replace).toHaveBeenCalledWith('/library?sort=author&view=list', undefined);
  });

  test('ignores lastLibraryParams when navBack=false', () => {
    sessionStorage.setItem('lastLibraryParams', 'sort=author');

    const router = mockRouter();
    navigateToLibrary(router, 'sort=title', undefined, false);

    expect(router.replace).toHaveBeenCalledWith('/library?sort=title', undefined);
  });

  test('falls back when lastLibraryParams is null and navBack=true', () => {
    const router = mockRouter();
    navigateToLibrary(router, 'sort=date', undefined, true);

    // Should still use the provided queryParams since sessionStorage has nothing
    expect(router.replace).toHaveBeenCalledWith('/library?sort=date', undefined);
  });
});

describe('redirectToLibrary', () => {
  test('calls redirect to /library', () => {
    redirectToLibrary();
    expect(redirect).toHaveBeenCalledWith('/library');
  });
});

describe('navigateToResetPassword', () => {
  test('navigates to /auth/recovery with redirect', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/settings', search: '' },
      writable: true,
    });

    const router = mockRouter();
    navigateToResetPassword(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toContain('/auth/recovery?redirect=');
    expect(url).toContain(encodeURIComponent('/settings'));
  });

  test('uses / as redirect when on /auth', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/auth', search: '' },
      writable: true,
    });

    const router = mockRouter();
    navigateToResetPassword(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toBe('/auth/recovery?redirect=%2F');
  });
});

describe('navigateToUpdatePassword', () => {
  test('navigates to /auth/update with redirect', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/user', search: '?tab=security' },
      writable: true,
    });

    const router = mockRouter();
    navigateToUpdatePassword(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toContain('/auth/update?redirect=');
    expect(url).toContain(encodeURIComponent('/user?tab=security'));
  });

  test('uses / as redirect when on /auth', () => {
    Object.defineProperty(window, 'location', {
      value: { pathname: '/auth', search: '' },
      writable: true,
    });

    const router = mockRouter();
    navigateToUpdatePassword(router);

    const url = router.push.mock.calls[0]![0] as string;
    expect(url).toBe('/auth/update?redirect=%2F');
  });
});

describe('showReaderWindow', () => {
  test('propagates a native window creation failure to the opening caller', async () => {
    windowEvents.creationError = true;
    await expect(showReaderWindow(makeAppService() as never, ['book1'])).rejects.toThrow(
      'window unavailable',
    );
  });
  test('creates a new WebviewWindow with correct URL', async () => {
    const appService = makeAppService();
    await showReaderWindow(appService as never, ['book1', 'book2']);

    expect(WebviewWindow).toHaveBeenCalled();
    const constructorCall = vi.mocked(WebviewWindow).mock.calls[0]!;
    const url = constructorCall[1]!.url as string;
    expect(url).toContain('/reader?');
    expect(url).toContain('ids=book1%2Bbook2');
  });

  test('preserves the exact CFI and transient highlight in the reader window URL', async () => {
    const appService = makeAppService();
    const cfi = 'epubcfi(/6/2!/4/2:1)';
    await showReaderWindow(
      appService as never,
      ['book1'],
      `cfi=${encodeURIComponent(cfi)}&highlight=search`,
    );

    const url = vi.mocked(WebviewWindow).mock.calls[0]![1]!.url as string;
    const params = new URLSearchParams(url.split('?')[1]);
    expect(params.get('ids')).toBe('book1');
    expect(params.get('cfi')).toBe(cfi);
    expect(params.get('highlight')).toBe('search');
  });

  test('uses macOS-specific window options', async () => {
    const appService = makeAppService(true);
    await showReaderWindow(appService as never, ['book1']);

    const constructorCall = vi.mocked(WebviewWindow).mock.calls[0]!;
    const options = constructorCall[1]!;
    // The overlay title bar hides its title text natively, so the window is
    // named like every other platform's.
    expect(options.title).toBe('Readest');
    expect(options.decorations).toBe(true);
    expect(options.titleBarStyle).toBe('overlay');
  });

  test('uses non-macOS window options (reader window is opaque)', async () => {
    const appService = makeAppService(false);
    await showReaderWindow(appService as never, ['book1']);

    const constructorCall = vi.mocked(WebviewWindow).mock.calls[0]!;
    const options = constructorCall[1]!;
    expect(options.title).toBe('Readest');
    expect(options.decorations).toBe(false);
    // Opaque: the reused reader window must not be transparent, or it fails to
    // repaint after the hide/show reuse cycle.
    expect(options.transparent).toBe(false);
    expect(options.shadow).toBe(true);
  });

  test('inherits the current window inner size as logical pixels', async () => {
    vi.mocked(getCurrentWindow).mockReturnValue({
      label: 'main',
      close: vi.fn(),
      innerSize: vi.fn().mockResolvedValue({ width: 2560, height: 1440 }),
      scaleFactor: vi.fn().mockResolvedValue(2),
    } as unknown as ReturnType<typeof getCurrentWindow>);
    const appService = makeAppService();

    await showReaderWindow(appService as never, ['book1']);

    const options = vi.mocked(WebviewWindow).mock.calls[0]![1]!;
    expect(options.width).toBe(1280);
    expect(options.height).toBe(720);
  });

  test('reuses an existing reader window via the open-book event instead of creating one', async () => {
    // Reader window hidden (Plan A hide-while-reading): bring it back + focus.
    const existing = {
      show: vi.fn().mockResolvedValue(undefined),
      setFocus: vi.fn().mockResolvedValue(undefined),
      unminimize: vi.fn().mockResolvedValue(undefined),
      isVisible: vi.fn().mockResolvedValue(false),
      isMinimized: vi.fn().mockResolvedValue(false),
      isFocused: vi.fn().mockResolvedValue(false),
    };
    (WebviewWindow.getByLabel as unknown as ReturnType<typeof vi.fn>).mockReturnValue(existing);
    const appService = makeAppService();

    await showReaderWindow(
      appService as never,
      ['book1'],
      'cfi=epubcfi%28%2F6%2F2%21%2F4%2F2%3A1%29',
    );

    expect(vi.mocked(emitTo)).toHaveBeenCalledWith('reader', 'open-book', {
      bookHash: 'book1',
      cfi: 'epubcfi(/6/2!/4/2:1)',
      highlight: undefined,
    });
    // Hidden reader window → show + unminimize + focus, no new window.
    expect(existing.show).toHaveBeenCalled();
    expect(existing.unminimize).toHaveBeenCalled();
    expect(existing.setFocus).toHaveBeenCalled();
    expect(WebviewWindow).not.toHaveBeenCalled();
  });

  test('does not act when the reader window is already visible and focused', async () => {
    const existing = {
      show: vi.fn().mockResolvedValue(undefined),
      setFocus: vi.fn().mockResolvedValue(undefined),
      unminimize: vi.fn().mockResolvedValue(undefined),
      isVisible: vi.fn().mockResolvedValue(true),
      isMinimized: vi.fn().mockResolvedValue(false),
      isFocused: vi.fn().mockResolvedValue(true),
    };
    (WebviewWindow.getByLabel as unknown as ReturnType<typeof vi.fn>).mockReturnValue(existing);

    await showReaderWindow(makeAppService() as never, ['book1']);

    expect(vi.mocked(emitTo)).toHaveBeenCalled();
    expect(existing.show).not.toHaveBeenCalled();
    expect(existing.unminimize).not.toHaveBeenCalled();
    expect(existing.setFocus).not.toHaveBeenCalled();
  });

  test('restores and focuses a minimized reader window', async () => {
    const existing = {
      show: vi.fn().mockResolvedValue(undefined),
      setFocus: vi.fn().mockResolvedValue(undefined),
      unminimize: vi.fn().mockResolvedValue(undefined),
      isVisible: vi.fn().mockResolvedValue(true),
      isMinimized: vi.fn().mockResolvedValue(true),
      isFocused: vi.fn().mockResolvedValue(false),
    };
    (WebviewWindow.getByLabel as unknown as ReturnType<typeof vi.fn>).mockReturnValue(existing);

    await showReaderWindow(makeAppService() as never, ['book1']);

    expect(existing.show).toHaveBeenCalled();
    expect(existing.unminimize).toHaveBeenCalled();
    expect(existing.setFocus).toHaveBeenCalled();
  });

  test('focuses a visible but unfocused reader window without re-showing', async () => {
    const existing = {
      show: vi.fn().mockResolvedValue(undefined),
      setFocus: vi.fn().mockResolvedValue(undefined),
      unminimize: vi.fn().mockResolvedValue(undefined),
      isVisible: vi.fn().mockResolvedValue(true),
      isMinimized: vi.fn().mockResolvedValue(false),
      isFocused: vi.fn().mockResolvedValue(false),
    };
    (WebviewWindow.getByLabel as unknown as ReturnType<typeof vi.fn>).mockReturnValue(existing);

    await showReaderWindow(makeAppService() as never, ['book1']);

    expect(existing.setFocus).toHaveBeenCalled();
    expect(existing.show).not.toHaveBeenCalled();
    expect(existing.unminimize).not.toHaveBeenCalled();
  });
});

describe('showLibraryWindow', () => {
  test('creates a new WebviewWindow with file params', async () => {
    const appService = makeAppService();
    await showLibraryWindow(appService as never, ['file1.epub', 'file2.epub']);

    expect(WebviewWindow).toHaveBeenCalled();
    const constructorCall = vi.mocked(WebviewWindow).mock.calls[0]!;
    const url = constructorCall[1]!.url as string;
    expect(url).toContain('/library?');
    expect(url).toContain('file=file1.epub');
    expect(url).toContain('file=file2.epub');
  });
});

describe('ensureMainLibraryWindow', () => {
  test('shows and focuses the existing main window when present', async () => {
    const main = {
      show: vi.fn().mockResolvedValue(undefined),
      unminimize: vi.fn().mockResolvedValue(undefined),
      setFocus: vi.fn().mockResolvedValue(undefined),
    };
    WebviewWindowCtor.getByLabel.mockResolvedValue(main);

    await ensureMainLibraryWindow(makeAppService() as never);

    expect(WebviewWindowCtor.getByLabel).toHaveBeenCalledWith('main');
    expect(main.show).toHaveBeenCalled();
    expect(main.unminimize).toHaveBeenCalled();
    expect(main.setFocus).toHaveBeenCalled();
    expect(WebviewWindow).not.toHaveBeenCalled();
  });

  test('creates a new main-labelled window pointing at /library when missing', async () => {
    WebviewWindowCtor.getByLabel.mockResolvedValue(null);

    await ensureMainLibraryWindow(makeAppService() as never);

    expect(WebviewWindow).toHaveBeenCalledTimes(1);
    const [label, options] = vi.mocked(WebviewWindow).mock.calls[0]!;
    expect(label).toBe('main');
    expect((options as { url: string }).url).toBe('/library');
  });

  test('returns false without creating when main is missing and createIfMissing is false', async () => {
    WebviewWindowCtor.getByLabel.mockResolvedValue(null);

    const ok = await ensureMainLibraryWindow(makeAppService() as never, {
      createIfMissing: false,
    });

    expect(ok).toBe(false);
    expect(WebviewWindow).not.toHaveBeenCalled();
  });
});

describe('closeReaderWindowOrGoToLibrary', () => {
  function makeAppServiceWithWindow(hasWindow = true) {
    return { isMacOSApp: false, hasWindow } as Record<string, unknown>;
  }

  test('on web platform, navigates current view to /library', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);

    const router = mockRouter();
    await closeReaderWindowOrGoToLibrary(makeAppServiceWithWindow() as never, router);

    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
    expect(WebviewWindowCtor.getByLabel).not.toHaveBeenCalled();
  });

  test('in Tauri main window, navigates the same window to /library', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    const close = vi.fn();
    vi.mocked(getCurrentWindow).mockReturnValue({
      label: 'main',
      close,
    } as unknown as ReturnType<typeof getCurrentWindow>);

    const router = mockRouter();
    await closeReaderWindowOrGoToLibrary(makeAppServiceWithWindow() as never, router);

    expect(close).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
  });

  test('in dedicated reader window, ensures main library window and closes self', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);
    const close = vi.fn().mockResolvedValue(undefined);
    vi.mocked(getCurrentWindow).mockReturnValue({
      label: 'reader-0',
      close,
    } as unknown as ReturnType<typeof getCurrentWindow>);
    const main = {
      show: vi.fn().mockResolvedValue(undefined),
      unminimize: vi.fn().mockResolvedValue(undefined),
      setFocus: vi.fn().mockResolvedValue(undefined),
    };
    WebviewWindowCtor.getByLabel.mockResolvedValue(main);

    const router = mockRouter();
    await closeReaderWindowOrGoToLibrary(makeAppServiceWithWindow() as never, router);

    expect(WebviewWindowCtor.getByLabel).toHaveBeenCalledWith('main');
    expect(main.show).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  test('uses lastLibraryParams from sessionStorage when navigating', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(false);
    sessionStorage.setItem('lastLibraryParams', 'sort=author');

    const router = mockRouter();
    await closeReaderWindowOrGoToLibrary(makeAppServiceWithWindow() as never, router);

    expect(router.replace).toHaveBeenCalledWith('/library?sort=author', undefined);
  });

  test('falls back to navigation when appService is null', async () => {
    vi.mocked(isTauriAppPlatform).mockReturnValue(true);

    const router = mockRouter();
    await closeReaderWindowOrGoToLibrary(null, router);

    expect(router.replace).toHaveBeenCalledWith('/library', undefined);
  });
});
