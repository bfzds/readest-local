import type { Book } from '@/types/book';
import type { Link } from './connection';
import type { Entry } from './library';

const LIBRARIES_KEY = 'readest-lan-device-libraries-v1';
const DEVICE_ID_KEY = 'readest-lan-device-id-v1';
const MAX_DEVICES = 16;

export interface LanDeviceGroup {
  id: string;
  name: string;
}

export interface LanDeviceLibrary {
  deviceId: string;
  name: string;
  syncedAt: number;
  books: Entry[];
  groups: LanDeviceGroup[];
  covers: Record<string, string>;
}

export interface ActiveLanDevice {
  deviceId: string;
  name: string;
  link: Link;
  state: 'connected' | 'reconnecting';
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const activeDevices = new Map<string, ActiveLanDevice>();

function storageOrDefault(storage?: StorageLike): StorageLike | undefined {
  if (storage) return storage;
  if (typeof localStorage === 'undefined') return undefined;
  return localStorage;
}

function validDeviceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
}

function safeParse<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function sanitizeEntry(value: unknown): Entry | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Partial<Entry>;
  if (
    typeof row.id !== 'string' ||
    !row.id ||
    row.id.length > 128 ||
    typeof row.title !== 'string' ||
    typeof row.author !== 'string' ||
    typeof row.format !== 'string'
  ) {
    return undefined;
  }
  return {
    ...row,
    id: row.id,
    title: row.title.slice(0, 240),
    author: row.author.slice(0, 240),
    format: row.format.slice(0, 16),
  };
}

function sanitizeLibrary(value: unknown): LanDeviceLibrary | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Partial<LanDeviceLibrary>;
  if (
    !validDeviceId(row.deviceId) ||
    typeof row.name !== 'string' ||
    !Number.isFinite(row.syncedAt) ||
    !Array.isArray(row.books)
  ) {
    return undefined;
  }
  const books = row.books.map(sanitizeEntry).filter((book): book is Entry => !!book);
  const groups = Array.isArray(row.groups)
    ? row.groups.filter(
        (group): group is LanDeviceGroup =>
          !!group &&
          typeof group.id === 'string' &&
          typeof group.name === 'string' &&
          group.id.length <= 128 &&
          group.name.length <= 160,
      )
    : [];
  const covers =
    row.covers && typeof row.covers === 'object'
      ? Object.fromEntries(
          Object.entries(row.covers).filter(
            ([id, cover]) =>
              id.length <= 128 &&
              typeof cover === 'string' &&
              cover.startsWith('data:image/') &&
              cover.length <= 20_000,
          ),
        )
      : {};
  return {
    deviceId: row.deviceId,
    name: row.name.trim().slice(0, 64) || 'LAN device',
    syncedAt: row.syncedAt ?? Date.now(),
    books,
    groups,
    covers,
  };
}

export function getLocalLanDeviceId(storage?: StorageLike): string {
  const target = storageOrDefault(storage);
  if (!target) return crypto.randomUUID();
  try {
    const existing = target.getItem(DEVICE_ID_KEY);
    if (validDeviceId(existing)) return existing;
    const created = crypto.randomUUID();
    target.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

export function loadLanDeviceLibraries(storage?: StorageLike): LanDeviceLibrary[] {
  const target = storageOrDefault(storage);
  if (!target) return [];
  const parsed = safeParse<unknown>(target.getItem(LIBRARIES_KEY));
  if (!Array.isArray(parsed)) return [];
  const byId = new Map<string, LanDeviceLibrary>();
  for (const raw of parsed) {
    const library = sanitizeLibrary(raw);
    if (library) byId.set(library.deviceId, library);
  }
  return [...byId.values()].sort((a, b) => b.syncedAt - a.syncedAt).slice(0, MAX_DEVICES);
}

export function saveLanDeviceLibraries(libraries: LanDeviceLibrary[], storage?: StorageLike): void {
  const target = storageOrDefault(storage);
  if (!target) return;
  try {
    target.setItem(LIBRARIES_KEY, JSON.stringify(libraries.slice(0, MAX_DEVICES)));
  } catch {
    // Browsing the last synced shelf must not fail just because storage is full.
  }
}

export function upsertLanDeviceLibrary(
  library: LanDeviceLibrary,
  storage?: StorageLike,
): LanDeviceLibrary[] {
  const next = [
    library,
    ...loadLanDeviceLibraries(storage).filter((row) => row.deviceId !== library.deviceId),
  ].slice(0, MAX_DEVICES);
  saveLanDeviceLibraries(next, storage);
  return next;
}

export function removeLanDeviceLibrary(
  deviceId: string,
  storage?: StorageLike,
): LanDeviceLibrary[] {
  const next = loadLanDeviceLibraries(storage).filter((row) => row.deviceId !== deviceId);
  saveLanDeviceLibraries(next, storage);
  return next;
}

export function patchLanDeviceBook(
  deviceId: string,
  bookId: string,
  patch: Partial<Entry>,
  storage?: StorageLike,
): LanDeviceLibrary[] {
  const next = loadLanDeviceLibraries(storage).map((library) =>
    library.deviceId === deviceId
      ? {
          ...library,
          books: library.books.map((book) => (book.id === bookId ? { ...book, ...patch } : book)),
        }
      : library,
  );
  saveLanDeviceLibraries(next, storage);
  return next;
}

export function setActiveLanDevice(device: ActiveLanDevice | undefined): void {
  if (!device) return;
  activeDevices.set(device.deviceId, device);
}

export function clearActiveLanDevice(deviceId: string): void {
  activeDevices.delete(deviceId);
}

export function getActiveLanDevice(deviceId: string): ActiveLanDevice | undefined {
  return activeDevices.get(deviceId);
}

export function activeLanDevices(): ActiveLanDevice[] {
  return [...activeDevices.values()];
}

export function lanDeviceGroups(libraries: LanDeviceLibrary[]): string[] {
  return [
    ...new Set(
      libraries.flatMap((library) => [
        ...library.groups.map((group) => group.name),
        ...library.books.flatMap((book) => (book.group ? [book.group] : [])),
      ]),
    ),
  ];
}

export function projectLanBooks(books: Book[], libraries: LanDeviceLibrary[]): Book[] {
  const localHashes = new Set(books.filter((book) => !book.deletedAt).map((book) => book.hash));
  return libraries.flatMap((library) =>
    library.books.map((entry) => {
      const active = activeDevices.get(library.deviceId);
      return {
        hash: `lan:${library.deviceId}:${entry.id}`,
        format: entry.format.toUpperCase() as Book['format'],
        title: entry.title,
        author: entry.author,
        groupName: entry.group,
        groupId: entry.groupId,
        createdAt: entry.createdAt ?? library.syncedAt,
        updatedAt: entry.updatedAt ?? library.syncedAt,
        progress: entry.progress,
        readingStatus: entry.readingStatus,
        readingPositionUpdatedAt: entry.readingPositionUpdatedAt,
        readingPositionDeviceId: entry.readingPositionDeviceId,
        readingPositionTieBreaker: entry.readingPositionTieBreaker,
        shelfIndex: entry.shelfIndex,
        coverImageUrl: library.covers[entry.id] ?? null,
        lanSource: {
          deviceId: library.deviceId,
          deviceName: library.name,
          bookId: entry.id,
          syncedAt: library.syncedAt,
          online: active?.state === 'connected',
          localBookHash: localHashes.has(entry.id) ? entry.id : undefined,
        },
      };
    }),
  );
}
