import { beforeEach, describe, expect, it } from 'vitest';

import {
  loadLanDeviceLibraries,
  removeLanDeviceLibrary,
  upsertLanDeviceLibrary,
} from '@/services/lan/deviceStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';

const localBook = {
  hash: 'shared',
  title: 'Local copy',
  author: '',
  format: 'EPUB',
  groupName: '小说/科幻/短篇',
  createdAt: 1,
  updatedAt: 1,
} as Book;

describe('paired-device shelf projection', () => {
  beforeEach(() => {
    localStorage.clear();
    useLibraryStore.setState({
      library: [],
      localLibrary: [],
      lanDeviceLibraries: [],
      lanGroupNames: [],
      persistentGroupNames: [],
      groups: {},
      visibleLibrary: [],
      libraryLoaded: false,
    });
  });

  it('keeps local plus two sources and preserves nested and empty groups', () => {
    upsertLanDeviceLibrary({
      deviceId: '11111111-1111-4111-8111-111111111111',
      name: 'Tablet',
      syncedAt: 10,
      groups: [
        { id: 'g', name: '小说/科幻/短篇' },
        { id: 'e', name: '小说/待读' },
      ],
      covers: {},
      books: [
        {
          id: 'shared',
          title: 'Tablet copy',
          author: '',
          format: 'EPUB',
          group: '小说/科幻/短篇',
          shelfIndex: 2,
          readingPositionUpdatedAt: 100,
        },
        {
          id: 'remote-only',
          title: 'Tablet only',
          author: '',
          format: 'EPUB',
          group: '小说/科幻/短篇',
        },
      ],
    });
    upsertLanDeviceLibrary({
      deviceId: '22222222-2222-4222-8222-222222222222',
      name: 'Computer',
      syncedAt: 11,
      groups: [{ id: 'g', name: '小说/科幻/短篇' }],
      covers: {},
      books: [
        {
          id: 'shared',
          title: 'Computer copy',
          author: '',
          format: 'EPUB',
          group: '小说/科幻/短篇',
        },
      ],
    });

    useLibraryStore.getState().setLibrary([localBook]);
    const state = useLibraryStore.getState();
    expect(state.library).toHaveLength(4);
    expect(state.library.filter((book) => book.hash === 'shared')).toHaveLength(1);
    expect(state.library.filter((book) => book.lanSource?.localBookHash === 'shared')).toHaveLength(
      2,
    );
    expect(state.getGroupName(state.getGroupId('小说/待读')!)).toBe('小说/待读');
    expect(
      state.library.some(
        (book) =>
          book.lanSource?.bookId === 'remote-only' &&
          book.shelfIndex === undefined &&
          book.groupName === '小说/科幻/短篇',
      ),
    ).toBe(true);
  });

  it('removes only one device snapshot and leaves local books untouched', () => {
    upsertLanDeviceLibrary({
      deviceId: '11111111-1111-4111-8111-111111111111',
      name: 'Tablet',
      syncedAt: 10,
      groups: [],
      covers: {},
      books: [{ id: 'remote-only', title: 'Tablet only', author: '', format: 'EPUB' }],
    });
    useLibraryStore.getState().setLibrary([localBook]);
    expect(useLibraryStore.getState().library).toHaveLength(2);

    useLibraryStore.getState().removeLanDevice('11111111-1111-4111-8111-111111111111');
    expect(useLibraryStore.getState().library.map((book) => book.hash)).toEqual(['shared']);
    expect(loadLanDeviceLibraries()).toEqual([]);
    expect(removeLanDeviceLibrary('11111111-1111-4111-8111-111111111111')).toEqual([]);
  });
});
