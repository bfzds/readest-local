import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { Book } from '@/types/book';
import { useLibraryStore } from '@/store/libraryStore';
import { md5Fingerprint } from '@/utils/md5';
import Bookshelf from '@/app/library/components/Bookshelf';

vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
});
const fixture = vi.hoisted(() => ({
  envConfig: {},
  router: { replace: vi.fn() },
  params: new URLSearchParams('groupBy=group'),
  openBook: vi.fn(),
  deleteBook: vi.fn(async () => true),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => fixture.router,
  useSearchParams: () => fixture.params,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: fixture.envConfig, appService: null }),
}));
vi.mock('@/utils/tablet', () => ({ isAndroidTablet: () => true }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/app/library/hooks/useOpenBook', () => ({
  useOpenBook: () => ({ openBook: fixture.openBook }),
}));
vi.mock('@/app/library/components/BookItem', () => ({
  default: () => <div data-testid='cover' onClick={(e) => e.stopPropagation()} />,
}));
vi.mock('@/app/library/components/GroupItem', () => ({ default: () => null }));
vi.mock('@/app/library/components/RecentShelf', () => ({
  default: () => null,
  RECENT_SHELF_BOOK_COUNT: 5,
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
vi.mock('react-virtuoso', () => {
  const List = ({
    totalCount,
    itemContent,
  }: {
    totalCount: number;
    itemContent: (index: number) => ReactNode;
  }) =>
    Array.from({ length: totalCount }, (_, index) => <div key={index}>{itemContent(index)}</div>);
  return { Virtuoso: List, VirtuosoGrid: List };
});

const books: Book[] = ['Source', 'Member'].map((hash, i) => ({
  hash,
  title: hash,
  author: '',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
  ...(i ? { groupName: 'Target', groupId: md5Fingerprint('Target') } : {}),
}));
const finger = (x: number, y: number) => ({ identifier: 7, clientX: x, clientY: y });
const write = vi.fn(async () => {});
const previousWrite = useLibraryStore.getState().updateBooks;
let hit: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  useLibraryStore.setState({ updateBooks: write });
  render(
    <Bookshelf
      libraryBooks={books}
      highlightedBookHashes={new Set()}
      isSelectMode={false}
      isSelectAll={false}
      isSelectNone={false}
      onScrollerRef={vi.fn()}
      handleImportBooks={vi.fn()}
      handleBookDelete={fixture.deleteBook}
      handleBookPurge={vi.fn()}
      handleSetSelectMode={vi.fn()}
      handleShowDetailsBook={vi.fn()}
      handleLibraryNavigation={vi.fn()}
      contentSearch={null}
      onSearchContents={vi.fn()}
    />,
  );
  hit = vi.fn(() => screen.getByRole('button', { name: 'Target' }));
  Object.defineProperty(document, 'elementFromPoint', { value: hit, configurable: true });
});
afterEach(() => {
  cleanup();
  useLibraryStore.setState({ updateBooks: previousWrite });
  Reflect.deleteProperty(document, 'elementFromPoint');
  vi.clearAllMocks();
  vi.useRealTimers();
});
it('drops into an existing group at the release coordinates after Android cancels the pointer stream', () => {
  const cell = screen.getByRole('button', { name: 'Source' });
  fireEvent.touchStart(cell, { touches: [finger(20, 20)] });
  act(() => vi.advanceTimersByTime(350));
  expect(fireEvent.contextMenu(cell)).toBe(false);
  fireEvent.pointerCancel(cell, { pointerId: 7 });
  expect(fireEvent.touchMove(cell, { changedTouches: [finger(150, 120)] })).toBe(false);
  fireEvent.touchEnd(cell, { changedTouches: [finger(160, 130)] });
  expect(hit).toHaveBeenLastCalledWith(160, 130);
  expect(write).toHaveBeenCalledWith(
    fixture.envConfig,
    expect.arrayContaining([
      expect.objectContaining({
        hash: 'Source',
        groupName: 'Target',
        groupId: md5Fingerprint('Target'),
      }),
    ]),
  );
  fireEvent.click(cell);
  expect(fixture.openBook).not.toHaveBeenCalled();
  expect(screen.queryByText('Create New Group')).toBeNull();
});
it.each(['early scroll', 'touch cancellation'])('leaves the shelf unchanged on %s', (mode) => {
  const cell = screen.getByRole('button', { name: 'Source' });
  fireEvent.touchStart(cell, { touches: [finger(20, 20)] });
  if (mode === 'early scroll')
    expect(fireEvent.touchMove(cell, { changedTouches: [finger(20, 42)] })).toBe(true);
  act(() => vi.advanceTimersByTime(400));
  if (mode === 'touch cancellation') fireEvent.touchCancel(cell);
  fireEvent.touchEnd(cell, { changedTouches: [finger(160, 130)] });
  expect(write).not.toHaveBeenCalled();
});

it('opens a book exactly once on a short cover tap', () => {
  const cover = screen.getAllByTestId('cover')[0]!;
  fireEvent.pointerDown(cover, { pointerType: 'touch', pointerId: 1 });
  fireEvent.touchStart(cover, { touches: [finger(20, 20)] });
  fireEvent.pointerUp(cover, { pointerType: 'touch', pointerId: 1 });
  fireEvent.touchEnd(cover, { changedTouches: [finger(20, 20)] });
  fireEvent(cover, new PointerEvent('click', { pointerType: 'touch', bubbles: true }));
  expect(fixture.openBook).toHaveBeenCalledTimes(1);
  expect(write).not.toHaveBeenCalled();
});

it.each([
  'touchcancel',
  'Escape',
])('allows keyboard activation after cancelling a hold with %s', (reason) => {
  const cell = screen.getByRole('button', { name: 'Source' });
  fireEvent.touchStart(cell, { touches: [finger(20, 20)] });
  act(() => vi.advanceTimersByTime(350));
  if (reason === 'Escape') fireEvent.keyDown(window, { key: 'Escape' });
  else fireEvent.touchCancel(cell);
  const remove = screen.getByRole('button', { name: 'Delete Group' });
  remove.focus();
  fireEvent.click(remove, { detail: 0 });
  expect(screen.getByRole('button', { name: 'Confirm delete' })).toBeTruthy();
});

it('selects the held book when the finger lifts without dragging', () => {
  const cell = screen.getByRole('button', { name: 'Source' });
  fireEvent.touchStart(cell, { touches: [finger(20, 20)] });
  act(() => vi.advanceTimersByTime(350));
  fireEvent.touchEnd(cell, { changedTouches: [finger(20, 20)] });
  expect(useLibraryStore.getState().getSelectedBooks()).toContain('Source');
  expect(fixture.openBook).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it('keeps a touch deletion pending until the user explicitly confirms', async () => {
  const remove = screen.getByRole('button', { name: 'Delete Group' });
  fireEvent.click(remove);
  fireEvent.pointerLeave(remove, { pointerType: 'touch' });
  expect(fixture.deleteBook).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(fixture.deleteBook).not.toHaveBeenCalled();
  fireEvent.click(remove);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));
  });
  expect(fixture.deleteBook).toHaveBeenCalledExactlyOnceWith(books[1], false);
});
