import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearActiveLanDevice, setActiveLanDevice } from '@/services/lan/deviceStore';
import { loadLanBookContent } from '@/services/lan/reader';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

const remoteBook = {
  hash: 'lan:tablet:remote',
  title: 'Remote',
  author: '',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
  lanSource: {
    deviceId: 'tablet',
    deviceName: 'Tablet',
    bookId: 'remote',
    syncedAt: 1,
    localBookHash: 'remote',
  },
} as Book;

const service = (available: boolean) =>
  ({
    isBookAvailable: vi.fn().mockResolvedValue(available),
    loadBookContent: vi.fn(async (book: Book) => ({
      book,
      file: new File(['local'], 'local.epub'),
    })),
  }) as unknown as AppService;

afterEach(() => clearActiveLanDevice('tablet'));

describe('paired book content', () => {
  it('prompts for the owning device when it is offline', async () => {
    await expect(loadLanBookContent(service(false), remoteBook)).rejects.toThrow(
      'Connect to Tablet',
    );
  });

  it('prefers a local body without importing the remote copy', async () => {
    const appService = service(true);
    const localBook = { ...remoteBook, hash: 'remote', lanSource: undefined };
    const content = await loadLanBookContent(appService, remoteBook, localBook);
    expect(content.book.hash).toBe('remote');
    expect(appService.loadBookContent).toHaveBeenCalledWith(localBook);
  });

  it('opens only the remote range handle when no local body exists', async () => {
    const request = vi.fn().mockResolvedValue({ size: 4 });
    setActiveLanDevice({
      deviceId: 'tablet',
      name: 'Tablet',
      state: 'connected',
      link: { request } as never,
    });
    const appService = service(false);
    const content = await loadLanBookContent(appService, remoteBook);
    expect(appService.loadBookContent).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith('open', { id: 'remote' });
    expect(content.file.size).toBe(4);
  });
});
