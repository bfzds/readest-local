import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Bookshelf from '@/app/library/components/Bookshelf';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import { eventDispatcher } from '@/utils/event';

vi.hoisted(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
});
const fixture = vi.hoisted(() => ({
  params: new URLSearchParams('groupBy=group'),
  router: { replace: vi.fn() },
  env: { envConfig: {}, appService: null },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => fixture.router,
  useSearchParams: () => fixture.params,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => fixture.env }));
vi.mock('@/app/library/hooks/useOpenBook', () => ({ useOpenBook: () => ({ openBook: vi.fn() }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('react-virtuoso', () => ({ Virtuoso: () => null, VirtuosoGrid: () => null }));
vi.mock('@/app/library/components/RecentShelf', () => ({
  default: () => null,
  RECENT_SHELF_BOOK_COUNT: 5,
}));

const initialStore = useLibraryStore.getState();
afterEach(() => {
  cleanup();
  fixture.params.delete('q');
  useLibraryStore.setState(initialStore, true);
});

const book: Book = {
  hash: 'a'.repeat(32),
  format: 'EPUB',
  title: 'Sample',
  author: '',
  createdAt: 1,
  updatedAt: 1,
};
const renderShelf = (libraryBooks = [book], handleBookDelete = vi.fn(async () => true)) => {
  render(
    <Bookshelf
      libraryBooks={libraryBooks}
      highlightedBookHashes={new Set()}
      isSelectMode
      isSelectAll={false}
      isSelectNone={false}
      onScrollerRef={vi.fn()}
      handleImportBooks={vi.fn()}
      handleBookDelete={handleBookDelete}
      handleBookPurge={vi.fn()}
      handleSetSelectMode={vi.fn()}
      handleShowDetailsBook={vi.fn()}
      handleLibraryNavigation={vi.fn()}
      contentSearch={null}
      onSearchContents={vi.fn()}
    />,
  );
  return handleBookDelete;
};
const requestBookDeletion = () =>
  act(() => eventDispatcher.dispatch('delete-books', { ids: [book.hash] }));
const clickAlert = (name: string) =>
  fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name }));

it('can confirm a book deletion after cancelling the preceding request', async () => {
  const remove = renderShelf();
  await requestBookDeletion();
  clickAlert('Cancel');
  expect(remove).not.toHaveBeenCalled();
  await requestBookDeletion();
  await act(async () => {
    clickAlert('Delete');
  });
  expect(remove).toHaveBeenCalledExactlyOnceWith(book, false);
});

it('keeps a previously cancelled empty group when confirming a book deletion', async () => {
  const store = useLibraryStore.getState();
  const group = store.addPersistentGroup('Empty');
  renderShelf();
  act(() => store.setSelectedBooks([group.id]));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  clickAlert('Cancel');
  await requestBookDeletion();
  await act(async () => {
    clickAlert('Delete');
  });
  expect(useLibraryStore.getState().persistentGroupNames).toContain('Empty');
});

it('does not delete a hidden book when a search makes its parent group appear empty', async () => {
  fixture.params.set('q', 'unmatched');
  const store = useLibraryStore.getState();
  const group = store.addPersistentGroup('Parent');
  const child = store.addPersistentGroup('Parent/Child');
  const remove = renderShelf([{ ...book, groupName: child.name, groupId: child.id }]);
  act(() => store.setSelectedBooks([group.id]));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await act(async () => {
    clickAlert('Delete');
  });
  expect(remove).not.toHaveBeenCalled();
  expect(useLibraryStore.getState().persistentGroupNames).toContain(child.name);
});
