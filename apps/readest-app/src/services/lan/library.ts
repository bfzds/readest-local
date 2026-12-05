import type { AppService } from '@/types/system';
import type { SelectedFile } from '@/hooks/useFileSelector';
import type { Book, BookConfig } from '@/types/book';
import { getCoverFilename } from '@/utils/book';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { RemoteFile, type ClosableFile } from '@/utils/file';
import { isContentURI, isFileURI, isValidURL } from '@/utils/misc';
import { withBookProgressLock } from '@/services/bookProgressLock';
import { CHUNK, decodeBytes, encodeBytes, Link, RequestError, type Handler } from './connection';
import {
  chooseReadingPosition,
  compareReadingPositions,
  positionFromConfig,
  type ReadingPosition,
} from './position';

export interface Entry {
  id: string;
  title: string;
  author: string;
  format: string;
  group?: string;
  groupId?: string;
  shelfIndex?: number;
  progress?: Book['progress'];
  readingStatus?: Book['readingStatus'];
  updatedAt?: number;
  createdAt?: number;
  thumbnail?: boolean;
  readingPositionUpdatedAt?: number;
  readingPositionDeviceId?: string;
  readingPositionTieBreaker?: string;
}
export type Position = ReadingPosition;
const MAX_UPLOAD = 128 * 1024 * 1024;
const UPLOAD_IDLE_MS = 90_000;
const PAGE_SIZE = 8;
const uploadFormats = [
  'epub',
  'pdf',
  'txt',
  'mobi',
  'azw',
  'azw3',
  'cbz',
  'fb2',
  'fbz',
  'zip',
  'md',
];
export const LAN_BOOK_ACCEPT_FORMATS = uploadFormats.map((extension) => `.${extension}`).join(',');
export const UPLOAD_TOO_LARGE = 'Each book can be up to 128 MiB';
export const POSITION_CHANGED = 'Reading position changed on another device';
// Kept for API compatibility with the old standalone LAN reader. New clients
// never reject a save merely because the host has the book open.
export const HOST_READING = 'Close the book on the host before syncing progress';
let reservedBytes = 0;
let writes = Promise.resolve();
function serialize<T>(operation: () => Promise<T>) {
  const task = writes.then(operation);
  writes = task.then(
    () => {},
    () => {},
  );
  return task;
}
function textField(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max) throw new RequestError('Invalid value');
  return value;
}
const positionOf = (config: BookConfig): Position => positionFromConfig(config);

function overlayPosition(config: BookConfig, position: ReadingPosition): BookConfig {
  return {
    ...config,
    location: position.location || config.location,
    progress:
      position.page !== undefined && position.total !== undefined
        ? [position.page, position.total]
        : config.progress,
    readingPositionUpdatedAt: position.updatedAt,
    readingPositionDeviceId: position.deviceId,
    readingPositionTieBreaker: position.tieBreaker,
  };
}

export function serveLibrary(service: AppService): Handler {
  let upload: { name: string; size: number; parts: ArrayBuffer[]; length: number } | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let finishing = false;
  let opened: { id: string; file: File } | undefined;
  let disposed = false;
  const cancelUpload = () => {
    clearTimeout(expiry);
    if (!upload) return;
    reservedBytes -= upload.size;
    upload = undefined;
  };
  const renewUpload = () => {
    clearTimeout(expiry);
    expiry = setTimeout(cancelUpload, UPLOAD_IDLE_MS);
  };
  const closeFile = () => {
    const file = opened?.file as ClosableFile | undefined;
    opened = undefined;
    void file?.close?.().catch(() => {});
  };
  const handle: Handler = async (op, args) => {
    if (disposed) throw new RequestError('Disconnected');
    if (op === 'cancelUpload') {
      cancelUpload();
      return true;
    }
    if (op === 'close') {
      if (opened?.id === args['id']) closeFile();
      return true;
    }
    if (op === 'time') return Date.now();
    const library = useLibraryStore.getState();
    if (!library.libraryLoaded) throw new RequestError('Library is loading');
    if (op === 'list') {
      const offset = Number(args['offset']);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new RequestError('Invalid offset');
      return library
        .getLocalVisibleLibrary()
        .slice(offset, offset + PAGE_SIZE)
        .map(
          (b): Entry => ({
            id: b.hash,
            title: b.title.slice(0, 240),
            author: b.author.slice(0, 240),
            format: b.format,
            group: b.groupName?.slice(0, 160),
            groupId: b.groupId,
            shelfIndex: b.shelfIndex,
            progress: b.progress,
            readingStatus: b.readingStatus,
            updatedAt: b.updatedAt,
            createdAt: b.createdAt,
            thumbnail: Boolean(b.coverImageUrl || b.coverHash || b.metadata?.coverImageUrl),
            readingPositionUpdatedAt: b.readingPositionUpdatedAt,
            readingPositionDeviceId: b.readingPositionDeviceId,
            readingPositionTieBreaker: b.readingPositionTieBreaker,
          }),
        );
    }
    if (op === 'groups') {
      const offset = args['offset'];
      if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
        throw new RequestError('Invalid offset');
      const localNames = new Set<string>(library.persistentGroupNames ?? []);
      for (const book of library.localLibrary) {
        if (!book.groupName || book.deletedAt) continue;
        let name = '';
        for (const segment of book.groupName.split('/')) {
          name = name ? `${name}/${segment}` : segment;
          localNames.add(name);
        }
      }
      return library
        .getGroups()
        .filter((group) => localNames.has(group.name))
        .slice(offset, offset + PAGE_SIZE)
        .map(({ id, name }) => ({ id, name }));
    }
    if (op === 'begin') {
      const name = textField(args['name'], 255);
      const size = Number(args['size']);
      if (
        !name ||
        /[\\/:\x00-\x1f]/.test(name) ||
        !Number.isSafeInteger(size) ||
        size < 1 ||
        size > MAX_UPLOAD ||
        !uploadFormats.includes(name.toLowerCase().split('.').pop() ?? '')
      ) {
        throw new RequestError('Unsupported file or file size');
      }
      if (upload || finishing || reservedBytes + size > MAX_UPLOAD)
        throw new RequestError('Host is busy importing books');
      upload = { name, size, parts: [], length: 0 };
      reservedBytes += size;
      renewUpload();
      return true;
    }
    if (op === 'append') {
      if (!upload || args['offset'] !== upload.length)
        throw new RequestError('Upload out of sequence');
      const part = decodeBytes(textField(args['data'], Math.ceil(CHUNK / 3) * 4));
      if (!part.length || part.length > CHUNK || upload.length + part.length > upload.size)
        throw new RequestError('Invalid chunk');
      upload.parts.push(part.buffer);
      upload.length += part.length;
      renewUpload();
      return true;
    }
    if (op === 'finish') {
      if (!upload || upload.length !== upload.size) throw new RequestError('Incomplete upload');
      const completed = upload;
      upload = undefined;
      finishing = true;
      clearTimeout(expiry);
      try {
        return await serialize(async () => {
          if (disposed) throw new RequestError('Disconnected');
          const file = new File(completed.parts, completed.name);
          completed.parts = [];
          const rows = [...useLibraryStore.getState().localLibrary];
          const book = await service.importBook(file, rows);
          if (!book) throw new RequestError('Import failed');
          const persisted = (await service.saveLibraryBooks([book])).find(
            (row) => row.hash === book.hash,
          );
          if (!persisted || persisted.deletedAt) throw new RequestError('Book unavailable');
          const saved = { ...persisted, coverImageUrl: book.coverImageUrl };
          useLibraryStore
            .getState()
            .setLibrary([
              ...useLibraryStore.getState().library.filter((b) => b.hash !== book.hash),
              saved,
            ]);
          return book.hash;
        });
      } finally {
        reservedBytes -= completed.size;
        finishing = false;
      }
    }
    const id = textField(args['id'], 128);
    const book = library.getLocalBookByHash(id);
    if (!book || book.deletedAt) throw new RequestError('Book unavailable');
    if (op === 'cover') {
      const path = getCoverFilename(book);
      if (!(await service.exists(path, 'Books'))) return null;
      const file = (await service.openFile(path, 'Books')) as ClosableFile;
      try {
        if (file.size > 16 * 1024 * 1024) return null;
        const bitmap = await createImageBitmap(new Blob([await file.arrayBuffer()]));
        try {
          const canvas = document.createElement('canvas');
          const scale = Math.min(1, 176 / Math.max(bitmap.width, bitmap.height));
          canvas.width = Math.max(1, Math.round(bitmap.width * scale));
          canvas.height = Math.max(1, Math.round(bitmap.height * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) return null;
          ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          const image = canvas.toDataURL('image/jpeg', 0.64);
          return image.length <= 15000 ? image : null;
        } finally {
          bitmap.close();
        }
      } finally {
        await file.close?.();
      }
    }
    if (op === 'rename' || op === 'move' || op === 'remove')
      return serialize(async () => {
        if (disposed) throw new RequestError('Disconnected');
        const store = useLibraryStore.getState();
        const latest = store.getLocalBookByHash(id);
        if (!latest || latest.deletedAt) throw new RequestError('Book unavailable');
        const now = Date.now();
        const edited = { ...latest, updatedAt: now };
        if (op === 'rename') {
          const title = textField(args['title'], 240).trim();
          if (!title || latest.title.slice(0, 240) !== args['previous'])
            throw new RequestError('Book changed; refresh the library');
          edited.sourceTitle = latest.sourceTitle || latest.title;
          edited.title = title;
          edited.metadataUpdatedAt = now;
        } else if (op === 'move') {
          const groupId = textField(args['groupId'], 128);
          const groupName = groupId ? store.getGroupName(groupId) : undefined;
          if (
            (latest.groupName || '').slice(0, 160) !== args['previous'] ||
            (groupId && !groupName)
          )
            throw new RequestError('Book changed; refresh the library');
          edited.groupId = groupId || undefined;
          edited.groupName = groupName;
        } else {
          if (latest.title.slice(0, 240) !== args['previous'])
            throw new RequestError('Book changed; refresh the library');
          edited.deletedAt = now;
        }
        const persisted = (await service.saveLibraryBooks([edited])).find((row) => row.hash === id);
        if (
          !persisted ||
          persisted.deletedAt !== edited.deletedAt ||
          persisted.title !== edited.title ||
          persisted.groupName !== edited.groupName
        )
          throw new RequestError('Book changed; refresh the library');
        useLibraryStore
          .getState()
          .setLibrary(
            useLibraryStore
              .getState()
              .library.map((b) =>
                b.hash === id ? { ...persisted, coverImageUrl: b.coverImageUrl } : b,
              ),
          );
        return true;
      });
    if (op === 'open') {
      const { file } = await service.loadBookContent(book);
      closeFile();
      opened = { id, file };
      if (disposed) {
        closeFile();
        throw new RequestError('Book unavailable');
      }
      return { size: file.size };
    }
    if (op === 'read') {
      const start = Number(args['start']),
        end = Number(args['end']);
      if (
        opened?.id !== id ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end <= start ||
        end - start > CHUNK ||
        end > opened.file.size
      )
        throw new RequestError('Invalid range');
      return encodeBytes(new Uint8Array(await opened.file.slice(start, end).arrayBuffer()));
    }
    if (op === 'position' || op === 'savePosition' || op === 'syncPosition')
      return serialize(() =>
        withBookProgressLock(id, async () => {
          if (disposed) throw new RequestError('Disconnected');
          const settings = useSettingsStore.getState().settings;
          const latest = useLibraryStore.getState().getLocalBookByHash(id);
          if (!latest || latest.deletedAt) throw new RequestError('Book unavailable');
          const diskConfig = await service.loadBookConfig(latest, settings);
          const memoryConfig = useBookDataStore.getState().getConfig(id);
          const diskPosition = positionOf(diskConfig);
          const memoryPosition = memoryConfig ? positionFromConfig(memoryConfig) : undefined;
          const current = chooseReadingPosition(diskPosition, memoryPosition)!;
          if (op === 'position') return current;

          const location =
            typeof args['location'] === 'string' ? args['location'].slice(0, 4096) : '';
          const updatedAt = Number(args['updatedAt']);
          const page = Number(args['page']);
          const total = Number(args['total']);
          const hasIncoming =
            !!location &&
            Number.isFinite(updatedAt) &&
            updatedAt > 0 &&
            Number.isSafeInteger(page) &&
            Number.isSafeInteger(total) &&
            page >= 1 &&
            total >= page;
          // Legacy savePosition callers did not send a reading timestamp. New
          // clients always use syncPosition; keeping the alias avoids treating
          // an in-flight old request as a corrupt position.
          if (!hasIncoming && op !== 'savePosition') return current;
          const incoming: ReadingPosition | undefined = hasIncoming
            ? {
                location,
                fraction: Math.max(0, Math.min(1, page / total)),
                page,
                total,
                updatedAt,
                deviceId:
                  typeof args['deviceId'] === 'string' ? args['deviceId'].slice(0, 128) : '',
                tieBreaker:
                  typeof args['tieBreaker'] === 'string' ? args['tieBreaker'].slice(0, 128) : '',
                revision: '',
              }
            : undefined;
          if (!incoming) return current;
          if (disposed) throw new RequestError('Disconnected');
          const winner = chooseReadingPosition(current, incoming)!;
          if (compareReadingPositions(current, incoming) >= 0) return current;
          const next = overlayPosition(diskConfig, winner);
          await service.saveBookConfig(latest, next, settings);
          if (useBookDataStore.getState().getConfig(id))
            useBookDataStore.getState().setConfig(id, {
              location: next.location,
              progress: next.progress,
              readingPositionUpdatedAt: next.readingPositionUpdatedAt,
              readingPositionDeviceId: next.readingPositionDeviceId,
              readingPositionTieBreaker: next.readingPositionTieBreaker,
            });
          await service.saveLibraryBooks([
            {
              ...latest,
              progress: next.progress,
              updatedAt: Date.now(),
              readingPositionUpdatedAt: next.readingPositionUpdatedAt,
              readingPositionDeviceId: next.readingPositionDeviceId,
              readingPositionTieBreaker: next.readingPositionTieBreaker,
            },
          ]);
          useLibraryStore
            .getState()
            .updateBookProgress(
              id,
              next.progress ?? [1, 1],
              latest.readingStatus,
              next.readingPositionUpdatedAt,
            );
          return positionOf(next);
        }),
      );
    throw new RequestError('Unknown request');
  };
  handle.dispose = () => {
    disposed = true;
    cancelUpload();
    closeFile();
  };
  return handle;
}

export async function listBooks(link: Link) {
  const all: Entry[] = [];
  for (;;) {
    const page = await link.request<Entry[]>('list', { offset: all.length });
    all.push(...page);
    if (page.length < PAGE_SIZE) return all;
  }
}

export async function listGroups(link: Link) {
  const all: Array<{ id: string; name: string }> = [];
  for (;;) {
    const page = await link.request<typeof all>('groups', { offset: all.length });
    all.push(...page);
    if (page.length < PAGE_SIZE) return all;
  }
}

export async function uploadBook(
  link: Link,
  file: File,
  progress: (fraction: number) => void,
  name = file.name,
) {
  if (file.size > MAX_UPLOAD) throw new RequestError(UPLOAD_TOO_LARGE);
  await link.request('begin', { name, size: file.size });
  try {
    for (let i = 0; i < file.size; i += CHUNK) {
      const bytes = new Uint8Array(await file.slice(i, i + CHUNK).arrayBuffer());
      await link.request('append', { offset: i, data: encodeBytes(bytes) });
      progress((i + bytes.length) / file.size);
    }
    await link.request('finish');
  } catch (error) {
    void link.request('cancelUpload').catch(() => {});
    throw error;
  }
}

export async function uploadSelection(link: Link, service: AppService, selected: SelectedFile) {
  const { file, path, name } = selected;
  if (file) return uploadBook(link, file, () => {}, name || file.name);
  // NativeAppService may first copy a document-provider URI to local disk.
  // WebView's picker instead exposes a readable File without that copy.
  if (!path || isContentURI(path) || isFileURI(path) || isValidURL(path))
    throw new RequestError('Choose this book from the LAN library file picker');
  const source = (await service.openFile(path, 'None')) as ClosableFile;
  try {
    await uploadBook(link, source, () => {}, name || source.name);
  } finally {
    await source.close?.();
  }
}

export async function openRemoteBook(link: Link, entry: Entry): Promise<RemoteFile> {
  const { size } = await link.request<{ size: number }>('open', { id: entry.id });
  class PeerFile extends RemoteFile {
    override get size() {
      return size;
    }
    override async close() {
      await super.close();
      void link.request('close', { id: entry.id }).catch(() => {});
    }
    override async fetchRangePart(start: number, end: number) {
      end = Math.min(size - 1, end);
      const bytes = new Uint8Array(Math.max(0, end - start + 1));
      const readChunk = async (offset: number) => {
        const stop = Math.min(end + 1, offset + CHUNK);
        const part = decodeBytes(
          await link.request<string>('read', { id: entry.id, start: offset, end: stop }),
        );
        if (part.length !== stop - offset) throw new Error('Incomplete range');
        bytes.set(part, offset - start);
      };
      // Overlap round trips without queueing the rest of a large chapter on the tablet.
      for (let offset = start; offset <= end; ) {
        const batch: Promise<void>[] = [];
        while (offset <= end && batch.length < 4) {
          batch.push(readChunk(offset));
          offset += CHUNK;
        }
        await Promise.all(batch);
      }
      return bytes.buffer;
    }
  }
  return new PeerFile('', 'book.' + entry.format.toLowerCase());
}
