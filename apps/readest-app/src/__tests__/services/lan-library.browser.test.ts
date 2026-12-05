import { expect, it } from 'vitest';
import { type Peer } from '@/services/lan/session';
import {
  listBooks,
  listGroups,
  openRemoteBook,
  uploadBook,
  uploadSelection,
  type Position,
} from '@/services/lan/library';
import { useLibraryStore } from '@/store/libraryStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { AppService } from '@/types/system';
import type { Book, BookConfig } from '@/types/book';
import { DocumentLoader } from '@/libs/document';
import { createTestSession } from './lan-test-session';

it('pairs two guests, reads an EPUB, imports to the host and protects a newer position', async () => {
  const book = { hash: 'test', title: 'Sample', author: '', format: 'EPUB', updatedAt: 1 } as Book;
  const bytes = await (
    await fetch(new URL('../fixtures/data/sample-alice.epub', import.meta.url))
  ).arrayBuffer();
  const file = new File([bytes], 'sample.epub');
  let position = {
    updatedAt: 1,
    location: 'epubcfi(/6/2)',
    progress: [2, 10],
    readingPositionUpdatedAt: 100,
    readingPositionDeviceId: 'host',
    readingPositionTieBreaker: 'host',
  } as BookConfig;
  let stored = [book];
  const service = {
    loadBookContent: async () => ({ file }),
    importBook: async (source: File) => {
      expect(await source.arrayBuffer()).toEqual(bytes);
      return { ...book, hash: 'added' };
    },
    saveLibraryBooks: async ([row]: Book[]) => {
      stored = [...stored.filter((b) => b.hash !== row!.hash), row!];
      return stored;
    },
    loadBookConfig: async () => position,
    saveBookConfig: async (_book: Book, next: BookConfig) => {
      position = next;
    },
  } as unknown as AppService;
  useLibraryStore.getState().setLibrary(stored);
  useLibraryStore.getState().addPersistentGroup('Sample Group');
  const hostSession = createTestSession();
  const firstSession = createTestSession();
  const secondSession = createTestSession();
  const pair = async (session: typeof firstSession) => {
    const host = await hostSession.invite(service, 'Host');
    const guest = await session.join(host.ticket, 'Guest');
    await hostSession.accept(host.peer, guest.ticket);
    await expect.poll(() => guest.peer.state).toBe('connected');
    return guest.peer;
  };
  let first: Peer | undefined;
  try {
    first = await pair(firstSession);
    const second = await pair(secondSession);
    const a = first.link!,
      b = second.link!;
    const [entry] = await listBooks(a);
    const remote = await openRemoteBook(a, entry!);
    const parsed = await new DocumentLoader(remote).open();
    expect(parsed.format).toBe('EPUB');
    expect(parsed.book.sections.length).toBeGreaterThan(1);
    await parsed.book.destroy?.();
    const pdfBytes = await (
      await fetch(new URL('../fixtures/data/sample-alice.pdf', import.meta.url))
    ).arrayBuffer();
    const pdfService = service as unknown as { loadBookContent: () => Promise<{ file: File }> };
    pdfService.loadBookContent = async () => ({ file: new File([pdfBytes], 'sample.pdf') });
    const pdf = await new DocumentLoader(
      await openRemoteBook(a, { ...entry!, format: 'PDF' }),
    ).open();
    expect(pdf.format).toBe('PDF');
    await pdf.book.destroy?.();
    await uploadBook(a, file, () => {});
    await expect(uploadSelection(a, service, { path: 'content://example/book' })).rejects.toThrow(
      'picker',
    );
    expect((await listBooks(b)).length).toBe(2);
    await a.request('rename', { id: 'test', previous: 'Sample', title: 'Changed' });
    expect((await listBooks(b)).find((row) => row.id === 'test')?.title).toBe('Changed');
    const [group] = await listGroups(a);
    await a.request('move', { id: 'test', previous: '', groupId: group!.id });
    expect((await listBooks(b)).find((row) => row.id === 'test')?.group).toBe('Sample Group');

    const initial = await b.request<Position>('position', { id: 'test' });
    expect(initial).toMatchObject({ location: 'epubcfi(/6/2)', fraction: 0.2 });
    const next = {
      id: 'test',
      location: 'epubcfi(/6/4)',
      page: 3,
      total: 10,
      updatedAt: 200,
      deviceId: 'reader-a',
      tieBreaker: 'reader-a',
    };
    // The host reader may remain open; a newer actual page turn must still win.
    useReaderStore.setState({ bookKeys: ['test-reader'] });
    await a.request('syncPosition', next);
    expect(await b.request('position', { id: 'test' })).toMatchObject({
      location: next.location,
      updatedAt: 200,
    });

    // An old request is idempotent: it receives the winner and cannot overwrite it.
    const stale = await a.request<Position>('syncPosition', {
      ...next,
      location: 'epubcfi(/6/6)',
      updatedAt: 150,
    });
    expect(stale.location).toBe(next.location);
    useReaderStore.setState({ bookKeys: [] });
    expect(position.progress).toEqual([3, 10]);

    const env = { getAppService: async () => service } as Parameters<
      ReturnType<typeof useBookDataStore.getState>['saveConfig']
    >[0];
    const settings = useSettingsStore.getState().settings;
    const reopened = await service.loadBookConfig(book, settings);
    expect(reopened.location).toBe(next.location);
    useBookDataStore.setState({
      booksData: {
        test: {
          id: 'test',
          book,
          file,
          config: reopened,
          bookDoc: null,
          isFixedLayout: false,
        },
      },
    });
    useBookDataStore.getState().setConfig('test-reader', {
      location: 'epubcfi(/6/10)',
      progress: [5, 10],
      readingPositionUpdatedAt: 400,
      readingPositionDeviceId: 'host',
      readingPositionTieBreaker: 'host',
    });
    const protectedByOpenReader = await a.request<Position>('syncPosition', {
      ...next,
      location: 'epubcfi(/6/18)',
      updatedAt: 350,
    });
    expect(protectedByOpenReader).toMatchObject({
      location: 'epubcfi(/6/10)',
      updatedAt: 400,
    });
    await useBookDataStore.getState().saveConfig(
      env,
      'test-reader',
      {
        ...reopened,
        location: 'epubcfi(/6/8)',
        progress: [4, 10],
        readingPositionUpdatedAt: 500,
        readingPositionDeviceId: 'host',
        readingPositionTieBreaker: 'host',
      },
      settings,
    );
    expect(await b.request('position', { id: 'test' })).toMatchObject({
      location: 'epubcfi(/6/8)',
      fraction: 0.4,
      updatedAt: 500,
    });

    const olderChapterLoses = await a.request<Position>('syncPosition', {
      ...next,
      location: 'epubcfi(/6/6)',
      updatedAt: 450,
    });
    expect(olderChapterLoses.location).toBe('epubcfi(/6/8)');

    await a.request('remove', { id: 'added', previous: 'Sample' });
    expect((await listBooks(b)).map((row) => row.id)).toEqual(['test']);
    expect(stored.find((row) => row.hash === 'added')?.deletedAt).toBeTruthy();
    firstSession.disconnect(first);
    expect((await listBooks(b)).map((row) => row.id)).toEqual(['test']);
  } finally {
    useReaderStore.setState({ bookKeys: [] });
    useBookDataStore.getState().clearBookData('test');
    for (const session of [hostSession, firstSession, secondSession]) {
      for (const peer of session.devices()) session.disconnect(peer);
    }
  }
}, 60000);
