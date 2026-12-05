import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import i18n from '@/i18n/i18n';
import { getActiveLanDevice } from './deviceStore';
import { openRemoteBook } from './library';
import { decodeBytes, CHUNK } from './connection';
import { isLanHostWindow, requestLanProxy } from './proxy';
import { RemoteFile } from '@/utils/file';

class ProxyRemoteFile extends RemoteFile {
  constructor(
    private readonly deviceId: string,
    private readonly bookId: string,
    private readonly fileSize: number,
    format: string,
  ) {
    super('', `book.${format.toLowerCase()}`);
  }

  override get size() {
    return this.fileSize;
  }

  override async fetchRangePart(start: number, end: number) {
    const stop = Math.min(this.fileSize, end + 1);
    const bytes = new Uint8Array(Math.max(0, stop - start));
    for (let offset = start; offset < stop; offset += CHUNK) {
      const partEnd = Math.min(stop, offset + CHUNK);
      const encoded = await requestLanProxy<string>(
        this.deviceId,
        'read',
        { id: this.bookId, start: offset, end: partEnd },
        20_000,
      );
      const part = decodeBytes(encoded);
      if (part.length !== partEnd - offset) throw new Error('Incomplete range');
      bytes.set(part, offset - start);
    }
    return bytes.buffer;
  }

  override async close() {
    await super.close();
    void requestLanProxy(this.deviceId, 'close', { id: this.bookId }).catch(() => {});
  }
}

export async function loadLanBookContent(
  appService: AppService,
  book: Book,
  localBook?: Book,
): Promise<{ book: Book; file: File }> {
  if (!book.lanSource) return appService.loadBookContent(book);

  if (localBook) {
    try {
      if (await appService.isBookAvailable(localBook)) {
        return appService.loadBookContent(localBook);
      }
    } catch {
      // Fall through to the paired device when the local copy went missing.
    }
  }

  const active = getActiveLanDevice(book.lanSource.deviceId);
  if (!active || active.state !== 'connected') {
    if (appService.hasWindow && !isLanHostWindow()) {
      const { size } = await requestLanProxy<{ size: number }>(
        book.lanSource.deviceId,
        'open',
        { id: book.lanSource.bookId },
        15_000,
      );
      return {
        book,
        file: new ProxyRemoteFile(
          book.lanSource.deviceId,
          book.lanSource.bookId,
          size,
          book.format,
        ),
      };
    }
    throw new Error(
      i18n.t('Connect to {{device}} to read this book', {
        device: book.lanSource.deviceName,
      }),
    );
  }
  return {
    book,
    file: await openRemoteBook(active.link, {
      id: book.lanSource.bookId,
      title: book.title,
      author: book.author,
      format: book.format,
    }),
  };
}
