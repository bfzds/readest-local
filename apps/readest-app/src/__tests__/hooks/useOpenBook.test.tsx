import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useOpenBook } from '@/app/library/hooks/useOpenBook';
import { Book } from '@/types/book';
import BookOpeningStatus from '@/components/BookOpeningStatus';
import {
  beginOpening,
  finishOpening,
  finishOpeningView,
  takeOpeningTimeFromUrl,
  useBookOpening,
} from '@/store/bookOpening';

const mocks = vi.hoisted(() => ({
  available: vi.fn(),
  navigate: vi.fn(),
  dispatch: vi.fn(),
  newWindow: vi.fn(),
  settings: { openBookInNewWindow: false },
  pathname: '/library',
}));
vi.mock('next/navigation', () => ({ usePathname: () => mocks.pathname }));
vi.mock('@/store/themeStore', () => ({ useThemeStore: () => ({}) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isBookAvailable: mocks.available, hasWindow: true } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useAppRouter', () => ({ useAppRouter: () => ({}) }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: mocks.settings }),
}));
vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: mocks.dispatch } }));
vi.mock('@/utils/nav', () => ({
  navigateToReader: mocks.navigate,
  showReaderWindow: mocks.newWindow,
}));
const book = (hash: string) => ({ hash, filePath: hash }) as Book;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.settings.openBookInNewWindow = false;
  mocks.pathname = '/library';
  window.history.replaceState(null, '', '/library');
});
afterEach(() => {
  cleanup();
  finishOpening(useBookOpening.getState().opening);
  vi.useRealTimers();
});

test('a previous file check resolving late cannot open over the newly selected book', async () => {
  const { result } = renderHook(() => useOpenBook(vi.fn()));
  let resolve!: (available: boolean) => void;
  mocks.available.mockReturnValueOnce(new Promise<boolean>((done) => (resolve = done)));
  mocks.available.mockResolvedValueOnce(true);
  const first = result.current.openBook(book('first'));
  await result.current.openBook(book('second'));
  resolve(true);
  await first;
  vi.runAllTimers();
  expect(mocks.navigate.mock.calls.map((call) => call[1])).toEqual([['second']]);
});

test('a new window receives the click time from before the file check', async () => {
  mocks.settings.openBookInNewWindow = true;
  const { result } = renderHook(() => useOpenBook(vi.fn()));
  const start = Date.now();
  mocks.available.mockImplementationOnce(async () => {
    vi.advanceTimersByTime(400);
    return true;
  });
  await result.current.openBook(book('window'));
  expect(new URLSearchParams(mocks.newWindow.mock.calls[0]![2]).get('openingAt')).toBe(
    String(start),
  );
  expect(useBookOpening.getState().opening).toBeUndefined();
});

test('a paired-device book opens in a reader window while the library keeps the link', async () => {
  mocks.settings.openBookInNewWindow = true;
  const { result } = renderHook(() => useOpenBook(vi.fn()));
  const remote = {
    ...book('lan:tablet:remote'),
    lanSource: {
      deviceId: 'tablet',
      deviceName: 'Tablet',
      bookId: 'remote',
      syncedAt: 1,
    },
  } as Book;
  mocks.available.mockResolvedValueOnce(true);
  await result.current.openBook(remote);
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.newWindow).toHaveBeenCalledWith(
    expect.anything(),
    [remote.hash],
    expect.stringContaining('openingAt='),
  );
});

test('a fast book never displays the indicator', async () => {
  render(<BookOpeningStatus />);
  const { result } = renderHook(() => useOpenBook(vi.fn()));
  mocks.available.mockResolvedValueOnce(true);
  await act(() => result.current.openBook(book('fast')));
  const start = useBookOpening.getState().opening!.startedAt;
  act(() => {
    beginOpening('fast', start, 'fast-view');
    vi.advanceTimersByTime(499);
    finishOpeningView('fast-view');
    vi.advanceTimersByTime(1000);
  });
  expect(screen.queryByRole('status')).toBeNull();
});

test('mounting the app indicator after a fast reader cannot restart its timer', () => {
  mocks.pathname = '/reader';
  window.history.replaceState(
    null,
    '',
    `/reader?ids=fast&openingAt=${Date.now()}&cfi=target#anchor`,
  );
  beginOpening('fast', takeOpeningTimeFromUrl(), 'fast-view');
  finishOpeningView('fast-view');
  render(<BookOpeningStatus />);
  act(() => vi.advanceTimersByTime(501));
  expect(screen.queryByRole('status')).toBeNull();
  expect(useBookOpening.getState().opening).toBeUndefined();
  expect(window.location.search + window.location.hash).toBe('?ids=fast&cfi=target#anchor');
});

test('leaving the library during the file check cancels the pending navigation', async () => {
  const { result, unmount } = renderHook(() => useOpenBook(vi.fn()));
  let resolve!: (available: boolean) => void;
  mocks.available.mockReturnValueOnce(new Promise<boolean>((done) => (resolve = done)));
  const opening = result.current.openBook(book('leaving'));
  unmount();
  resolve(true);
  await opening;
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(useBookOpening.getState().opening).toBeUndefined();
});

test('a slow file check with duplicate taps shows one indicator and removes it when unavailable', async () => {
  render(<BookOpeningStatus />);
  const { result } = renderHook(() => useOpenBook(vi.fn()));
  let resolve!: (available: boolean) => void;
  mocks.available.mockReturnValueOnce(new Promise<boolean>((done) => (resolve = done)));
  const first = result.current.openBook(book('missing'));
  await result.current.openBook(book('missing'));
  act(() => vi.advanceTimersByTime(499));
  expect(screen.queryByRole('status')).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByRole('status').textContent).toBe('Opening book…');
  expect(mocks.available).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolve(false);
    await first;
  });
  expect(screen.queryByRole('status')).toBeNull();
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.dispatch).toHaveBeenCalledWith('delete-books', { ids: ['missing'] });
});

test.each([
  false,
  true,
])('slow rendering keeps the click deadline across navigation (new window: %s)', async (newWindow) => {
  const source = render(<BookOpeningStatus />);
  const { result, unmount } = renderHook(() => useOpenBook(vi.fn()));
  mocks.settings.openBookInNewWindow = newWindow;
  const start = Date.now();
  mocks.available.mockImplementationOnce(async () => {
    vi.advanceTimersByTime(350);
    return true;
  });
  await act(() => result.current.openBook(book('slow')));
  unmount();
  if (newWindow) source.unmount();
  mocks.pathname = '/reader';
  const target = newWindow ? mocks.newWindow : mocks.navigate;
  window.history.replaceState(null, '', `/reader?ids=slow&${target.mock.calls[0]![2]}`);
  const reader = newWindow ? render(<BookOpeningStatus />) : source;
  reader.rerender(<BookOpeningStatus />);
  expect(useBookOpening.getState().opening?.startedAt).toBe(start);
  expect(window.location.search).toBe('?ids=slow');
  act(() => {
    beginOpening('slow', useBookOpening.getState().opening!.startedAt, 'slow-view');
    vi.advanceTimersByTime(149);
  });
  expect(screen.queryByRole('status')).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  act(() => finishOpeningView('previous-view'));
  expect(screen.getByRole('status')).toBeTruthy();
  if (newWindow) {
    act(() => finishOpeningView('slow-view'));
  } else {
    mocks.pathname = '/library';
    reader.rerender(<BookOpeningStatus />);
  }
  expect(screen.queryByRole('status')).toBeNull();
});
