import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { type BookData, useBookDataStore } from '@/store/bookDataStore';
import { makeBookKey } from '@/utils/bookKey';

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
}));

const deviceId = '00000000-0000-4000-8000-000000000001';
const hashes = [`lan:${deviceId}:sample`, `lan:${deviceId}:sample-part-two`, 'abc123'];

function makeData(hash: string): BookData {
  return {
    id: hash,
    book: { hash, title: hash, author: '', format: 'EPUB', createdAt: 1, updatedAt: 1 },
    config: { updatedAt: 1, location: `location-${hash}` },
    file: null,
    bookDoc: null,
    isFixedLayout: false,
  };
}

const booksData = Object.fromEntries(hashes.map((hash) => [hash, makeData(hash)]));

beforeEach(() => useBookDataStore.setState({ booksData }));
afterEach(() => useBookDataStore.setState({ booksData: {} }));

it.each(hashes)('looks up %s by its original hash and its reader view key', (hash) => {
  const { getBookData, getConfig } = useBookDataStore.getState();
  const bookData = booksData[hash]!;
  for (const key of [hash, makeBookKey(hash)]) {
    expect(getBookData(key)).toBe(bookData);
    expect(getConfig(key)).toBe(bookData.config);
  }
});
