import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Link, PROTOCOL, type Handler } from '@/services/lan/connection';
import { serveLibrary } from '@/services/lan/library';
import { syncLanDeviceLibrary } from '@/services/lan/deviceSync';
import {
  clearActiveLanDevice,
  getActiveLanDevice,
  loadLanDeviceLibraries,
  setActiveLanDevice,
} from '@/services/lan/deviceStore';
import { loadLanBookContent } from '@/services/lan/reader';
import { pushLanReadingPosition, syncLanReadingPosition } from '@/services/lan/readerPosition';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book, BookConfig } from '@/types/book';
import type { AppService } from '@/types/system';
import { md5Fingerprint } from '@/utils/md5';

const FICTION = 'Fiction';
const SCIENCE = 'Fiction/Science';
const SHORT = 'Fiction/Science/Short';
const EMPTY_GROUP = 'Fiction/To read';
const TABLET_ID = '11111111-1111-4111-8111-111111111111';
const COMPUTER_ID = '22222222-2222-4222-8222-222222222222';

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
}

class Wire extends EventTarget {
  label = PROTOCOL;
  readyState: RTCDataChannelState = 'open';
  peer?: Wire;
  onmessage?: (event: { data: unknown }) => void;
  send(data: string) {
    const target = this.peer;
    if (!target || this.readyState !== 'open') throw new Error('Connection unavailable');
    queueMicrotask(() => target.onmessage?.({ data }));
  }
  close() {
    this.readyState = 'closed';
  }
}

interface Device {
  deviceId: string;
  name: string;
  storage: MemoryStorage;
  books: Book[];
  groups: string[];
  files: Map<string, Uint8Array>;
  configs: Map<string, BookConfig>;
  service: AppService;
}

interface DeviceContext {
  storage: Storage;
  groups: string[];
  books: Book[];
}

function baseConfig(): BookConfig {
  return { location: '', progress: [1, 1], updatedAt: 0, booknotes: [] } as unknown as BookConfig;
}

function makeDevice(deviceId: string, name: string): Device {
  const files = new Map<string, Uint8Array>();
  const configs = new Map<string, BookConfig>();
  const device: Device = {
    deviceId,
    name,
    storage: new MemoryStorage(),
    books: [],
    groups: [],
    files,
    configs,
    service: undefined as unknown as AppService,
  };
  device.service = {
    osPlatform: 'windows',
    hasWindow: false,
    isBookAvailable: async (book: Book) => files.has(book.hash),
    loadBookContent: async (book: Book) => ({
      book,
      file: new File([files.get(book.hash)! as unknown as BlobPart], book.hash + '.epub'),
    }),
    loadBookConfig: async (book: Book) => structuredClone(configs.get(book.hash) ?? baseConfig()),
    saveBookConfig: async (book: Book, config: BookConfig) => {
      configs.set(book.hash, structuredClone(config));
    },
    saveLibraryBooks: async (rows: Book[]) => rows,
    importBook: async () => undefined,
  } as unknown as AppService;
  return device;
}

function captureContext(): DeviceContext {
  return {
    storage: window.localStorage,
    groups: useLibraryStore.getState().persistentGroupNames,
    books: useLibraryStore.getState().library,
  };
}

function applyContext(context: DeviceContext) {
  Object.defineProperty(window, 'localStorage', {
    value: context.storage,
    configurable: true,
    writable: true,
  });
  useLibraryStore.setState({ persistentGroupNames: context.groups });
  useLibraryStore.getState().setLibrary(context.books);
}

function applyDevice(device: Device) {
  applyContext({ storage: device.storage, groups: device.groups, books: device.books });
}

// The host handler runs inside the same process, so its shelf and storage have to be
// swapped in around each request. Concurrent requests (list + groups) push twice
// before either settles, so the swap is reference counted: only the outermost entry
// switches, and only the outermost exit restores the caller.
let contextDepth = 0;
let savedContext: DeviceContext | undefined;

function pushDevice(device: Device): () => void {
  if (contextDepth === 0) {
    savedContext = captureContext();
    applyDevice(device);
  }
  contextDepth += 1;
  return () => {
    contextDepth -= 1;
    if (contextDepth === 0 && savedContext) {
      const restore = savedContext;
      savedContext = undefined;
      applyContext(restore);
    }
  };
}

function switchTo(device: Device) {
  contextDepth = 0;
  savedContext = undefined;
  applyDevice(device);
}

function servingHost(device: Device): Handler {
  const handler = serveLibrary(device.service);
  const guarded = (async (op: string, args: Record<string, unknown>) => {
    const restore = pushDevice(device);
    try {
      return await handler(op, args);
    } finally {
      restore();
    }
  }) as Handler;
  guarded.dispose = () => handler.dispose?.();
  return guarded;
}

function pair(host: Device) {
  const hostWire = new Wire();
  const guestWire = new Wire();
  hostWire.peer = guestWire;
  guestWire.peer = hostWire;
  const hostLink = new Link(hostWire as unknown as RTCDataChannel, servingHost(host));
  const guestLink = new Link(guestWire as unknown as RTCDataChannel);
  return { hostLink, guestLink };
}

function localRow(hash: string, title: string, group?: string): Book {
  return {
    hash,
    title,
    author: '',
    format: 'EPUB',
    groupName: group,
    groupId: group ? md5Fingerprint(group) : undefined,
    createdAt: 1,
    updatedAt: 1,
  } as unknown as Book;
}

type RangeFile = {
  size: number;
  fetchRangePart: (start: number, end: number) => Promise<ArrayBuffer>;
  close: () => Promise<void>;
};

// loadLanBookContent is typed as returning a plain File; a shared book is really a
// RemoteFile that streams ranges from the paired device.
const asRangeFile = (file: File) => file as unknown as RangeFile;

const findLanBook = (deviceId: string, bookId: string): Book => {
  const book = useLibraryStore.getState().getBookByHash('lan:' + deviceId + ':' + bookId);
  if (!book) throw new Error('Shared book missing from shelf');
  return book;
};

let epub: Uint8Array;
let originalStorage: Storage;

beforeEach(() => {
  originalStorage = window.localStorage;
  epub = new Uint8Array(readFileSync(resolve(__dirname, '../fixtures/data/sample-alice.epub')));
});

afterEach(() => {
  contextDepth = 0;
  savedContext = undefined;
  Object.defineProperty(window, 'localStorage', {
    value: originalStorage,
    configurable: true,
    writable: true,
  });
  clearActiveLanDevice(TABLET_ID);
  clearActiveLanDevice(COMPUTER_ID);
  useLibraryStore.setState({
    library: [],
    localLibrary: [],
    lanDeviceLibraries: [],
    lanGroupNames: [],
    persistentGroupNames: [],
    libraryLoaded: false,
    groups: {},
    hashIndex: new Map(),
    visibleLibrary: [],
  });
  useBookDataStore.setState({ booksData: {} });
});

describe('sharing a tablet library into the computer bookshelf', () => {
  it('groups a shared shelf, opens the body on demand, syncs the latest page both ways and survives removal', async () => {
    const tablet = makeDevice(TABLET_ID, 'Tablet');
    const computer = makeDevice(COMPUTER_ID, 'Computer');
    tablet.files.set('novel', epub);
    tablet.books = [
      localRow('novel', 'Sample novel', SHORT),
      localRow('essay', 'Sample essay', SCIENCE),
    ];
    tablet.groups = [FICTION, SCIENCE, SHORT, EMPTY_GROUP];
    computer.files.set('local', epub);
    computer.books = [localRow('local', 'Existing local book', 'Local')];
    computer.groups = ['Local'];

    // 1. Pair: the computer pulls the tablet snapshot and merges it into its own shelf.
    switchTo(computer);
    const first = pair(tablet);
    await syncLanDeviceLibrary(first.guestLink, { deviceId: tablet.deviceId, name: tablet.name });
    useLibraryStore.getState().refreshLanLibrary();

    const shelf = useLibraryStore.getState();
    expect(shelf.library.map((book) => book.hash).sort()).toEqual([
      'lan:' + TABLET_ID + ':essay',
      'lan:' + TABLET_ID + ':novel',
      'local',
    ]);
    expect(shelf.localLibrary).toHaveLength(1);
    expect(shelf.getGroups().map((group) => group.name)).toEqual(
      expect.arrayContaining([FICTION, SCIENCE, SHORT, EMPTY_GROUP, 'Local']),
    );
    const novel = findLanBook(tablet.deviceId, 'novel');
    expect(novel.groupName).toBe(SHORT);
    expect(novel.lanSource).toMatchObject({ deviceId: tablet.deviceId, deviceName: 'Tablet' });

    // 2. Open the shared book; only the requested ranges leave the tablet.
    setActiveLanDevice({
      deviceId: tablet.deviceId,
      name: tablet.name,
      link: first.guestLink,
      state: 'connected',
    });
    const remote = asRangeFile((await loadLanBookContent(computer.service, novel)).file);
    expect(remote.size).toBe(epub.byteLength);
    const head = new Uint8Array(await remote.fetchRangePart(0, 4095));
    expect(head).toEqual(epub.slice(0, 4096));
    const tailStart = epub.byteLength - 1024;
    const tail = new Uint8Array(await remote.fetchRangePart(tailStart, epub.byteLength - 1));
    expect(tail).toEqual(epub.slice(tailStart));
    await remote.close();

    // 3. Read up to chapter 20 on the computer and push the page turn.
    const chapter20 = 'epubcfi(/6/40!/4/2)';
    const chapter8 = 'epubcfi(/6/16!/4/2)';
    const readAtTwenty = {
      ...baseConfig(),
      location: chapter20,
      progress: [20, 40] as [number, number],
      readingPositionUpdatedAt: 1000,
      readingPositionDeviceId: computer.deviceId,
      readingPositionTieBreaker: computer.deviceId,
    };
    await pushLanReadingPosition(novel, readAtTwenty);
    expect(tablet.configs.get('novel')).toMatchObject({
      location: chapter20,
      readingPositionUpdatedAt: 1000,
    });

    // 4. The tablet resumes at chapter 20 on its own copy.
    const onTablet = structuredClone(tablet.configs.get('novel')!);
    expect(onTablet.location).toBe(chapter20);

    // 5. The tablet deliberately goes back to chapter 8; that page turn is newer.
    tablet.configs.set('novel', {
      ...onTablet,
      location: chapter8,
      progress: [8, 40],
      readingPositionUpdatedAt: 2000,
      readingPositionDeviceId: tablet.deviceId,
      readingPositionTieBreaker: tablet.deviceId,
    });

    // 6. Back on the computer the newer page wins even though the chapter is earlier.
    const reopened = await syncLanReadingPosition(novel, readAtTwenty);
    expect(reopened.location).toBe(chapter8);
    expect(reopened.progress).toEqual([8, 40]);

    // 7. Disconnecting keeps the last synced shelf browsable.
    clearActiveLanDevice(tablet.deviceId);
    useLibraryStore.getState().refreshLanLibrary();
    expect(useLibraryStore.getState().library).toHaveLength(3);

    // 8. Removing the device drops only what it contributed.
    useLibraryStore.getState().removeLanDevice(tablet.deviceId);
    const afterRemoval = useLibraryStore.getState();
    expect(afterRemoval.library.map((book) => book.hash)).toEqual(['local']);
    expect(afterRemoval.localLibrary).toHaveLength(1);
    expect(loadLanDeviceLibraries()).toHaveLength(0);

    // Both sides keep their own bodies.
    const localBody = await computer.service.loadBookContent(computer.books[0]!);
    expect(localBody.file.size).toBe(epub.byteLength);
    switchTo(tablet);
    expect(tablet.books).toHaveLength(2);
    const tabletBody = await tablet.service.loadBookContent(tablet.books[0]!);
    expect(tabletBody.file.size).toBe(epub.byteLength);
    switchTo(computer);
  }, 30000);

  it('works with the roles swapped: the computer shares and the tablet reads from it', async () => {
    const tablet = makeDevice(TABLET_ID, 'Tablet');
    const computer = makeDevice(COMPUTER_ID, 'Computer');
    computer.files.set('novel', epub);
    computer.books = [
      localRow('novel', 'Sample novel', SHORT),
      localRow('essay', 'Sample essay', SCIENCE),
    ];
    computer.groups = [FICTION, SCIENCE, SHORT, EMPTY_GROUP];
    tablet.files.set('local', epub);
    tablet.books = [localRow('local', 'Existing tablet book', 'Local')];
    tablet.groups = ['Local'];

    switchTo(tablet);
    const swapped = pair(computer);
    await syncLanDeviceLibrary(swapped.guestLink, {
      deviceId: computer.deviceId,
      name: computer.name,
    });
    useLibraryStore.getState().refreshLanLibrary();

    const shelf = useLibraryStore.getState();
    expect(shelf.library.map((book) => book.hash).sort()).toEqual([
      'lan:' + COMPUTER_ID + ':essay',
      'lan:' + COMPUTER_ID + ':novel',
      'local',
    ]);
    expect(shelf.localLibrary).toHaveLength(1);
    expect(shelf.getGroups().map((group) => group.name)).toEqual(
      expect.arrayContaining([FICTION, SCIENCE, SHORT, EMPTY_GROUP, 'Local']),
    );
    const novel = findLanBook(computer.deviceId, 'novel');
    expect(novel.lanSource).toMatchObject({ deviceId: computer.deviceId });

    setActiveLanDevice({
      deviceId: computer.deviceId,
      name: computer.name,
      link: swapped.guestLink,
      state: 'connected',
    });
    const remote = asRangeFile((await loadLanBookContent(tablet.service, novel)).file);
    expect(remote.size).toBe(epub.byteLength);
    await remote.close();

    const chapter20 = 'epubcfi(/6/40!/4/2)';
    const chapter8 = 'epubcfi(/6/16!/4/2)';
    const readAtTwenty = {
      ...baseConfig(),
      location: chapter20,
      progress: [20, 40] as [number, number],
      readingPositionUpdatedAt: 1000,
      readingPositionDeviceId: tablet.deviceId,
      readingPositionTieBreaker: tablet.deviceId,
    };
    await pushLanReadingPosition(novel, readAtTwenty);
    expect(computer.configs.get('novel')).toMatchObject({
      location: chapter20,
      readingPositionUpdatedAt: 1000,
    });

    computer.configs.set('novel', {
      ...structuredClone(computer.configs.get('novel')!),
      location: chapter8,
      progress: [8, 40],
      readingPositionUpdatedAt: 2000,
      readingPositionDeviceId: computer.deviceId,
      readingPositionTieBreaker: computer.deviceId,
    });
    const resumed = await syncLanReadingPosition(novel, readAtTwenty);
    expect(resumed.location).toBe(chapter8);

    clearActiveLanDevice(computer.deviceId);
    useLibraryStore.getState().removeLanDevice(computer.deviceId);
    expect(useLibraryStore.getState().library.map((book) => book.hash)).toEqual(['local']);
    expect(loadLanDeviceLibraries()).toHaveLength(0);

    switchTo(computer);
    expect(computer.books).toHaveLength(2);
    expect((await computer.service.loadBookContent(computer.books[0]!)).file.size).toBe(
      epub.byteLength,
    );
    switchTo(tablet);
    expect(getActiveLanDevice(computer.deviceId)).toBeUndefined();
  }, 30000);
});
