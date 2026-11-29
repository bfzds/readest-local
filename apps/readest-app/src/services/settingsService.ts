import { FileSystem } from '@/types/system';
import { LibrarySecondarySortByType, ReadSettings, SystemSettings } from '@/types/settings';
import { DEFAULT_HIGHLIGHT_COLORS, UserHighlightColor, ViewSettings } from '@/types/book';
import { v4 as uuidv4 } from 'uuid';
import {
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_VIEW_CONFIG,
  DEFAULT_READSETTINGS,
  SYSTEM_SETTINGS_VERSION,
  DEFAULT_TTS_CONFIG,
  DEFAULT_SYSTEM_SETTINGS,
  DEFAULT_CJK_VIEW_SETTINGS,
  DEFAULT_SCREEN_CONFIG,
  DEFAULT_TRANSLATOR_CONFIG,
  SETTINGS_FILENAME,
  DEFAULT_ANNOTATOR_CONFIG,
  DEFAULT_WORD_LENS_CONFIG,
  DEFAULT_EINK_VIEW_SETTINGS,
  DEFAULT_VIEW_SETTINGS_CONFIG,
} from './constants';
import { getTargetLang, isCJKEnv } from '@/utils/misc';
import { isAndroidTablet } from '@/utils/tablet';
import { safeLoadJSON, safeSaveJSON } from './persistence';
import { migratePageNavigationSettings } from '@/utils/serializer';

export interface Context {
  fs: FileSystem;
  isEink: boolean;
  isAppDataSandbox: boolean;
}

export function getDefaultViewSettings(ctx: Context): ViewSettings {
  return {
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LANGUAGE,
    ...DEFAULT_VIEW_CONFIG,
    ...DEFAULT_TTS_CONFIG,
    ...DEFAULT_SCREEN_CONFIG,
    ...DEFAULT_ANNOTATOR_CONFIG,
    ...DEFAULT_WORD_LENS_CONFIG,
    ...DEFAULT_VIEW_SETTINGS_CONFIG,
    ...(!ctx.isEink && isAndroidTablet() ? { scrolled: true } : {}),
    ...(ctx.isEink ? DEFAULT_EINK_VIEW_SETTINGS : {}),
    ...(isCJKEnv() ? DEFAULT_CJK_VIEW_SETTINGS : {}),
    ...{ ...DEFAULT_TRANSLATOR_CONFIG, translateTargetLang: getTargetLang() },
  };
}

/**
 * Normalize highlight color prefs into the current shape:
 * - `userHighlightColors` becomes `UserHighlightColor[]`. Legacy `string[]` entries
 *   are lifted into `{ hex }`. A legacy `highlightColorLabels` map (shipped only in
 *   draft builds of this feature) is folded in: hex entries attach to matching user
 *   colors, named entries move into `defaultHighlightLabels`.
 */
export function migrateHighlightColorPrefs(read: ReadSettings): void {
  const rawUser = (read.userHighlightColors ?? []) as unknown[];
  const userColors: UserHighlightColor[] = rawUser
    .map((entry) => {
      if (typeof entry === 'string') {
        return { hex: entry.trim().toLowerCase() };
      }
      if (entry && typeof entry === 'object' && 'hex' in entry) {
        const { hex, label } = entry as UserHighlightColor;
        return {
          hex: typeof hex === 'string' ? hex.trim().toLowerCase() : '',
          ...(label?.trim() ? { label: label.trim() } : {}),
        };
      }
      return { hex: '' };
    })
    .filter((entry) => entry.hex.startsWith('#'));

  read.defaultHighlightLabels = { ...(read.defaultHighlightLabels ?? {}) };

  const legacyLabels = (read as unknown as { highlightColorLabels?: unknown }).highlightColorLabels;
  if (legacyLabels && typeof legacyLabels === 'object') {
    const labels = legacyLabels as Record<string, unknown>;
    for (const name of DEFAULT_HIGHLIGHT_COLORS) {
      const value = labels[name];
      if (typeof value === 'string' && value.trim() && !read.defaultHighlightLabels[name]) {
        read.defaultHighlightLabels[name] = value.trim();
      }
    }
    for (const entry of userColors) {
      if (entry.label) continue;
      const value = labels[entry.hex];
      if (typeof value === 'string' && value.trim()) {
        entry.label = value.trim();
      }
    }
    delete (read as unknown as { highlightColorLabels?: unknown }).highlightColorLabels;
  }

  read.userHighlightColors = userColors;
}

/**
 * `librarySortBy2` was renamed to `libraryThenSortBy` (#5119). Carry a stored
 * pre-rename pick over so users keep their "Then by" sort, then drop the legacy
 * key so a later explicit `'none'` isn't resurrected on the next load.
 */
export function migrateLibraryThenSort(settings: SystemSettings): void {
  const legacy = settings as unknown as { librarySortBy2?: LibrarySecondarySortByType };
  if (!legacy.librarySortBy2) return;
  if (settings.libraryThenSortBy === 'none') {
    settings.libraryThenSortBy = legacy.librarySortBy2;
  }
  delete legacy.librarySortBy2;
}

export const migrateChineseConversion = (settings: SystemSettings, version: number): void => {
  if (version >= SYSTEM_SETTINGS_VERSION) return;
  if (settings.globalViewSettings?.convertChineseVariant === 'none') {
    settings.globalViewSettings.convertChineseVariant = 't2s';
  }
};

export async function loadSettings(ctx: Context): Promise<SystemSettings> {
  const defaultSettings: SystemSettings = {
    ...DEFAULT_SYSTEM_SETTINGS,
    version: SYSTEM_SETTINGS_VERSION,
    localBooksDir: await ctx.fs.getPrefix('Books'),
    koreaderSyncDeviceId: uuidv4(),
    globalReadSettings: {
      ...DEFAULT_READSETTINGS,
    },
    globalViewSettings: getDefaultViewSettings(ctx),
  } as SystemSettings;

  let settings = await safeLoadJSON<SystemSettings>(
    ctx.fs,
    SETTINGS_FILENAME,
    'Settings',
    defaultSettings,
  );

  const version = settings.version ?? 0;
  migrateChineseConversion(settings, version);
  if (ctx.isAppDataSandbox || version < SYSTEM_SETTINGS_VERSION) {
    settings.version = SYSTEM_SETTINGS_VERSION;
  }
  settings = {
    ...DEFAULT_SYSTEM_SETTINGS,
    ...settings,
  };
  settings.globalReadSettings = {
    ...DEFAULT_READSETTINGS,
    ...settings.globalReadSettings,
  };
  migrateHighlightColorPrefs(settings.globalReadSettings);
  settings.globalViewSettings = {
    ...getDefaultViewSettings(ctx),
    ...settings.globalViewSettings,
  };
  migratePageNavigationSettings(settings.globalViewSettings);

  settings.localBooksDir = await ctx.fs.getPrefix('Books');

  migrateLibraryThenSort(settings);

  // Older installs persisted the paginated defaults. Apply the tablet profile
  // once so subsequent launches honor the reader's own changes.
  let needsSave = false;
  if (!ctx.isEink && !settings.tabletReadingDefaultsApplied && isAndroidTablet()) {
    Object.assign(settings.globalViewSettings, {
      scrolled: true,
      scrolledDirection: 'vertical',
      noContinuousScroll: false,
    } satisfies Partial<ViewSettings>);
    settings.tabletReadingDefaultsApplied = true;
    needsSave = true;
  }

  if (!settings.kosync.deviceId) {
    settings.kosync.deviceId = uuidv4();
    needsSave = true;
  }

  if (!settings.bookorbit.deviceId) {
    settings.bookorbit.deviceId = uuidv4();
    needsSave = true;
  }

  if (!settings.replicaDeviceId) {
    settings.replicaDeviceId = uuidv4();
    needsSave = true;
  }

  if (needsSave) await saveSettings(ctx.fs, settings);
  return settings;
}

export async function saveSettings(fs: FileSystem, settings: SystemSettings): Promise<void> {
  await safeSaveJSON(fs, SETTINGS_FILENAME, 'Settings', settings);
}
