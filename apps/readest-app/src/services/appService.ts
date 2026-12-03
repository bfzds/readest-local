import { SystemSettings } from '@/types/settings';
import {
  AppPlatform,
  AppService,
  BaseDir,
  DeleteAction,
  DistChannel,
  FileInfo,
  FileItem,
  FileSystem,
  LibraryLock,
  OsPlatform,
  ResolvedPath,
  SaveLibraryBooksOptions,
  SelectDirectoryMode,
} from '@/types/system';
import { DatabaseOpts, DatabaseService } from '@/types/database';
import { SchemaType } from '@/services/database/migrate';
import { Book, BookConfig, BookContent, ImportBookOptions, ViewSettings } from '@/types/book';
import type { BookNav } from '@/services/nav';
import { getLibraryFilename, getLibraryBackupFilename } from '@/utils/book';

import { getOSPlatform } from '@/utils/misc';
import { CustomTextureInfo } from '@/styles/textures';
import { CustomFont, CustomFontInfo } from '@/styles/fonts';
import type { ImportedDictionary } from './dictionaries/types';
import type { SelectedFile } from '@/hooks/useFileSelector';

import * as BookSvc from './bookService';
import * as DictSvc from './dictionaries/dictionaryService';
import * as FontSvc from './fontService';
import * as ImageSvc from './imageService';
import * as LibrarySvc from './libraryService';
import * as Settings from './settingsService';

// B-7 复核：单进程内存保存互斥链（Node/浏览器/测试）。多个并行
// saveLibraryBooks 在链上串行执行 read-merge-write；跨 WebView 的互斥由
// NativeAppService 用 Tauri 文件锁覆盖（override 下方两方法）。
let librarySaveChain: Promise<unknown> = Promise.resolve();

/**
 * 把一次书库保存排进本窗口的串行链。
 *
 * 导出给 NativeAppService：它必须**先入链、再取跨窗口文件锁**，否则排队中的
 * 保存会握着文件锁等前面的保存跑完（旧实现正是如此，把临界区拉长、也放大了
 * "写完却没能释放"的窗口）。入链后不可再调 `super.saveLibraryBooks`——那会
 * 排进同一条链，与自己互相等待。
 */
export const runInLibrarySaveChain = <T>(task: () => Promise<T>): Promise<T> => {
  const run = librarySaveChain.then(task);
  librarySaveChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
};

export abstract class BaseAppService implements AppService {
  osPlatform: OsPlatform = getOSPlatform();
  appPlatform: AppPlatform = 'tauri';
  localBooksDir = '';
  unavailableRootDir: string | null = null;
  isMacOSApp = false;
  isLinuxApp = false;
  isAppDataSandbox = false;
  isWindowsApp = false;
  isPortableApp = false;
  isAppImage = false;
  isEink = false;
  hasTrafficLight = false;
  hasWindow = false;
  hasWindowBar = false;
  hasContextMenu = false;
  hasRoundedWindow = false;
  hasSafeAreaInset = false;
  hasHaptics = false;
  hasOrientationLock = false;
  hasScreenBrightness = false;
  hasAmbientLightSensor = false;
  hasIAP = false;
  canCustomizeRootDir = false;
  canReadExternalDir = false;
  supportsCanvasContext2DFilter = true;
  supportsViewTransitionsAPI = false;
  supportsViewTransitionGroup = false;
  distChannel = 'readest' as DistChannel;
  storefrontRegionCode: string | null = null;
  isOnlineCatalogsAccessible = true;

  protected CURRENT_MIGRATION_VERSION = 20260706;

  protected abstract fs: FileSystem;
  protected abstract resolvePath(fp: string, base: BaseDir): ResolvedPath;

  abstract init(): Promise<void>;
  abstract setCustomRootDir(customRootDir: string): Promise<void>;
  abstract selectDirectory(mode: SelectDirectoryMode): Promise<string>;
  abstract selectFiles(name: string, extensions: string[]): Promise<string[]>;
  abstract saveFile(
    filename: string,
    content: string | ArrayBuffer | null,
    options?: {
      filePath?: string;
      mimeType?: string;
      share?: boolean;
      sharePosition?: { x: number; y: number; preferredEdge?: 'top' | 'bottom' | 'left' | 'right' };
    },
  ): Promise<boolean>;
  abstract saveImageToGallery(
    filename: string,
    content: ArrayBuffer,
    mimeType: string,
  ): Promise<boolean>;
  abstract ask(message: string): Promise<boolean>;
  abstract openDatabase(
    schema: SchemaType,
    path: string,
    base: BaseDir,
    opts?: DatabaseOpts,
  ): Promise<DatabaseService>;

  // Databases live at the resolved fs path on native and node; the web app
  // overrides both because its databases live in OPFS under flattened names,
  // invisible to the IndexedDB-backed fs layer.
  async databaseExists(path: string, base: BaseDir): Promise<boolean> {
    return this.fs.exists(path, base);
  }

  async deleteDatabase(path: string, base: BaseDir): Promise<void> {
    await this.fs.removeFile(path, base).catch(() => {});
    await this.fs.removeFile(`${path}-wal`, base).catch(() => {});
  }

  protected async runMigrations(lastMigrationVersion: number): Promise<void> {
    if (lastMigrationVersion < 20251124) {
      try {
        await this.migrate20251124();
      } catch (error) {
        console.error('Error migrating to version 20251124:', error);
      }
    }
  }

  private async migrate20251124(): Promise<void> {
    console.log('Running migration for version 20251124 to rename the backup library file...');
    const oldBackupFilename = getLibraryBackupFilename();
    const newBackupFilename = `${getLibraryFilename()}.bak`;
    if (await this.fs.exists(oldBackupFilename, 'Books')) {
      try {
        const content = await this.fs.readFile(oldBackupFilename, 'Books', 'text');
        await this.fs.writeFile(newBackupFilename, 'Books', content);
        await this.fs.removeFile(oldBackupFilename, 'Books');
        console.log('Migration to rename backup library file completed successfully.');
      } catch (error) {
        console.error('Error during migration to rename backup library file:', error);
      }
    }
  }

  async prepareBooksDir() {
    this.localBooksDir = await this.fs.getPrefix('Books');
  }

  /**
   * A user-configured library root is untrusted input: the folder can be
   * deleted, live on an unplugged drive, or — under the macOS App Sandbox —
   * be a path the kernel refuses outright. Probe it once at startup so a bad
   * root is reported rather than thrown deep inside the first library read,
   * where the rejection had nothing to catch it and left the app on a blank
   * page. Never throws; the answer is the return value.
   */
  async isRootDirUsable(): Promise<boolean> {
    try {
      if (!(await this.fs.exists('', 'Books'))) {
        await this.fs.createDir('', 'Books', true);
      }
      return true;
    } catch {
      return false;
    }
  }

  async openFile(path: string, base: BaseDir, filename?: string): Promise<File> {
    return filename
      ? await this.fs.openFile(path, base, filename)
      : await this.fs.openFile(path, base);
  }

  async copyFile(
    srcPath: string,
    srcBase: BaseDir,
    dstPath: string,
    dstBase: BaseDir,
  ): Promise<void> {
    return await this.fs.copyFile(srcPath, srcBase, dstPath, dstBase);
  }

  async readFile(path: string, base: BaseDir, mode: 'text' | 'binary') {
    return await this.fs.readFile(path, base, mode);
  }

  async writeFile(path: string, base: BaseDir, content: string | ArrayBuffer | File) {
    return await this.fs.writeFile(path, base, content);
  }

  async createDir(path: string, base: BaseDir, recursive: boolean = true): Promise<void> {
    return await this.fs.createDir(path, base, recursive);
  }

  async deleteFile(path: string, base: BaseDir): Promise<void> {
    return await this.fs.removeFile(path, base);
  }

  async deleteDir(path: string, base: BaseDir, recursive: boolean = true): Promise<void> {
    return await this.fs.removeDir(path, base, recursive);
  }

  async resolveFilePath(path: string, base: BaseDir): Promise<string> {
    const prefix = await this.fs.getPrefix(base);
    if (!path) return prefix;
    // `base: 'None'` carries an already-absolute source path (in-place /
    // external books point `book.filePath` outside Books/<hash>/) and its
    // prefix is empty. Joining unconditionally turned `C:\Users\…` into
    // `/C:\Users\…` (and `/Users/…` into `//Users/…`), which the native
    // upload guard rejects as outside the fs scope — issue #4720.
    return prefix ? `${prefix}/${path}` : path;
  }

  async readDirectory(path: string, base: BaseDir, extensions?: string[]): Promise<FileItem[]> {
    return await this.fs.readDir(path, base, extensions);
  }

  async exists(path: string, base: BaseDir): Promise<boolean> {
    return await this.fs.exists(path, base);
  }

  async isDirectory(path: string, base: BaseDir): Promise<boolean> {
    try {
      const info = await this.fs.stats(path, base);
      return info.isDirectory;
    } catch {
      return false;
    }
  }

  async stats(path: string, base: BaseDir): Promise<FileInfo> {
    return await this.fs.stats(path, base);
  }

  async getImageURL(path: string): Promise<string> {
    return await this.fs.getImageURL(path);
  }

  private get settingsCtx(): Settings.Context {
    return {
      fs: this.fs,
      isEink: this.isEink,
      isAppDataSandbox: this.isAppDataSandbox,
    };
  }

  private get coverCtx(): BookSvc.CoverContext {
    return { fs: this.fs, appPlatform: this.appPlatform, localBooksDir: this.localBooksDir };
  }

  getDefaultViewSettings(): ViewSettings {
    return Settings.getDefaultViewSettings(this.settingsCtx);
  }

  async loadSettings(): Promise<SystemSettings> {
    const settings = await Settings.loadSettings(this.settingsCtx);
    this.localBooksDir = settings.localBooksDir;
    return settings;
  }

  async saveSettings(settings: SystemSettings): Promise<void> {
    await Settings.saveSettings(this.fs, settings);
  }

  getCoverImageUrl = (book: Book): string => BookSvc.getCoverImageUrl(this.coverCtx, book);

  getCoverImageBlobUrl = async (book: Book): Promise<string> =>
    BookSvc.getCoverImageBlobUrl(this.coverCtx, book);

  async getCachedImageUrl(pathOrUrl: string): Promise<string> {
    return BookSvc.getCachedImageUrl(this.coverCtx, pathOrUrl);
  }

  async generateCoverImageUrl(book: Book): Promise<string> {
    return BookSvc.generateCoverImageUrl(this.coverCtx, book);
  }

  async updateCoverImage(book: Book, imageUrl?: string, imageFile?: string): Promise<void> {
    return BookSvc.updateCoverImage(this.coverCtx, book, imageUrl, imageFile);
  }

  async computeCoverHash(book: Book): Promise<string | null> {
    return BookSvc.computeCoverHash(this.fs, book);
  }

  async importFont(file?: string | File): Promise<CustomFontInfo | null> {
    return FontSvc.importFont(this.fs, file);
  }

  async deleteFont(font: CustomFont): Promise<void> {
    return FontSvc.deleteFont(this.fs, font);
  }

  async importImage(file?: string | File): Promise<CustomTextureInfo | null> {
    return ImageSvc.importImage(this.fs, file);
  }

  async deleteImage(texture: CustomTextureInfo): Promise<void> {
    return ImageSvc.deleteImage(this.fs, texture);
  }

  async importDictionaries(
    files: SelectedFile[],
    existingDictionaries: ImportedDictionary[] = [],
  ): Promise<DictSvc.ImportDictionariesResult> {
    return DictSvc.importDictionaries(this.fs, files, existingDictionaries);
  }

  async deleteDictionary(dict: ImportedDictionary): Promise<void> {
    return DictSvc.deleteDictionary(this.fs, dict);
  }

  async importBook(
    file: string | File,
    books: Book[],
    options: ImportBookOptions = {},
  ): Promise<Book | null> {
    return BookSvc.importBook(this.fs, file, books, {
      saveBookConfig: this.saveBookConfig.bind(this),
      generateCoverImageUrl: this.generateCoverImageUrl.bind(this),
      // Pass the host platform through so the in-place fast path and the
      // lookup index can normalize source paths consistently on
      // case-insensitive filesystems (macOS / iOS / Windows).
      osPlatform: this.osPlatform,
      ...options,
    });
  }

  async deleteBook(book: Book, deleteAction: DeleteAction): Promise<void> {
    return BookSvc.deleteBook(this.fs, book, deleteAction);
  }

  async exportBook(book: Book): Promise<boolean> {
    return BookSvc.exportBook(
      this.fs,
      book,
      this.resolveFilePath.bind(this),
      this.copyFile.bind(this),
      this.saveFile.bind(this),
    );
  }

  async refreshBookMetadata(book: Book): Promise<boolean> {
    return BookSvc.refreshBookMetadata(this.fs, book);
  }

  async isBookAvailable(book: Book): Promise<boolean> {
    return BookSvc.isBookAvailable(this.fs, book);
  }

  async getBookFileSize(book: Book): Promise<number | null> {
    return BookSvc.getBookFileSize(this.fs, book);
  }

  async loadBookContent(book: Book): Promise<BookContent> {
    return BookSvc.loadBookContent(this.fs, book);
  }

  async resolveNativeBookFilePath(book: Book): Promise<string | null> {
    return BookSvc.resolveNativeBookFilePath(this.fs, this.resolveFilePath.bind(this), book);
  }

  async loadBookConfig(book: Book, settings: SystemSettings): Promise<BookConfig> {
    return BookSvc.loadBookConfig(this.fs, book, settings);
  }

  async fetchBookDetails(book: Book) {
    return BookSvc.fetchBookDetails(this.fs, book);
  }

  async saveBookConfig(book: Book, config: BookConfig, settings?: SystemSettings) {
    return BookSvc.saveBookConfig(this.fs, book, config, settings);
  }

  async loadBookNav(book: Book) {
    return BookSvc.loadBookNav(this.fs, book);
  }

  async saveBookNav(book: Book, nav: BookNav) {
    return BookSvc.saveBookNav(this.fs, book, nav);
  }

  async loadLibraryBooks(): Promise<Book[]> {
    return LibrarySvc.loadLibraryBooks(this.fs, this.generateCoverImageUrl.bind(this));
  }

  async acquireLibraryLock(): Promise<LibraryLock | null> {
    // 默认无跨进程锁：单进程内存串行链（saveLibraryBooks）已保证互斥。
    // NativeAppService 用 Tauri 文件锁覆盖，提供真正跨 WebView 的互斥。
    return null;
  }

  async releaseLibraryLock(_lock: LibraryLock): Promise<void> {}

  async renewLibraryLock(_lock: LibraryLock): Promise<void> {}

  async saveLibraryBooks(books: Book[], options?: SaveLibraryBooksOptions): Promise<Book[]> {
    // 默认（单进程 Node/浏览器/测试）：内存串行链保证 read-merge-write 不
    // 交错——多个并行保存依链依次执行，后者读取到前者写盘后的最新数据再
    // LWW 合并，不会互相覆盖。
    return runInLibrarySaveChain(async () => LibrarySvc.saveLibraryBooks(this.fs, books, options));
  }
}
