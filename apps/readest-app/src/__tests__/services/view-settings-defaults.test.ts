import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_BOOK_LAYOUT } from '@/services/constants';
import { getDefaultViewSettings, loadSettings, saveSettings } from '@/services/settingsService';
import { applyReadingLayout, getMaxInlineSize } from '@/utils/config';
import { getDockedPanels } from '@/app/reader/utils/panelLayout';
import type { FileSystem } from '@/types/system';

const ctx = { fs: {} as FileSystem, isEink: false, isAppDataSandbox: false };

function setDisplay(width: number, height: number, shortSide = 813, os = 'Android') {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(os);
  vi.stubGlobal('screen', { width: 1219, height: shortSide });
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('innerHeight', height);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('view settings defaults', () => {
  it('resolves each view in the same window and keeps manual and vertical sizing independent', () => {
    setDisplay(1219, 813);
    const settings = { ...getDefaultViewSettings(ctx), maxColumnCount: 3 };
    const wide = { width: 1219, height: 813 };
    const narrow = { width: 590, height: 813 };
    expect(getMaxInlineSize(settings, wide)).toBe(900);
    expect(getMaxInlineSize(settings, narrow)).toBe(590);
    expect(
      getMaxInlineSize({ ...settings, maxInlineSizeManual: true, maxInlineSize: 850 }, narrow),
    ).toBe(850);
    expect(getMaxInlineSize({ ...settings, vertical: true, maxInlineSize: 800 }, narrow)).toBe(813);
    const renderer = document.createElement('div');
    const paged = { ...settings, scrolled: false };
    applyReadingLayout(renderer, paged, wide);
    expect(renderer.getAttribute('max-column-count')).toBe('2');
    applyReadingLayout(renderer, paged, narrow);
    expect(renderer.getAttribute('max-column-count')).toBe('1');
    const set = vi.spyOn(renderer, 'setAttribute');
    applyReadingLayout(renderer, paged, narrow);
    expect(set).not.toHaveBeenCalled();
    applyReadingLayout(renderer, { ...paged, maxColumnCount: 1 }, wide);
    expect(renderer.getAttribute('max-column-count')).toBe('1');
  });

  it('docks visible pinned panels only while they leave enough space for reading', () => {
    expect(getDockedPanels(1100, '25%', '25%')).toEqual({ sidebar: true, notebook: true });
    expect(getDockedPanels(1100, '40%', '25%')).toEqual({ sidebar: true, notebook: false });
    expect(getDockedPanels(1100, null, '25%')).toEqual({ sidebar: false, notebook: true });
    expect(getDockedPanels(700, '45%', null)).toEqual({ sidebar: false, notebook: false });
    expect(getDockedPanels(1100, '25%', '25%')).toEqual({ sidebar: true, notebook: true });
  });
  it('defaults scrolledDirection to vertical (readest#4995)', () => {
    expect(DEFAULT_BOOK_LAYOUT.scrolledDirection).toBe('vertical');
  });

  it('opens a tablet in continuous scroll even if first launched in portrait', () => {
    setDisplay(813, 1219);
    expect(getDefaultViewSettings(ctx)).toMatchObject({
      scrolled: true,
      noContinuousScroll: false,
      scrolledDirection: 'vertical',
    });
    expect(getDefaultViewSettings({ ...ctx, isEink: true }).scrolled).toBe(false);
  });

  it('applies the tablet profile on upgrade and keeps later manual settings on reopen', async () => {
    const files = new Map<string, string>();
    const fs = {
      getPrefix: async () => '/books',
      readFile: async (name: string) => files.get(name),
      writeFile: async (name: string, _base: string, data: string) => {
        files.set(name, data);
      },
    } as unknown as FileSystem;
    setDisplay(412, 900, 412);
    const existing = await loadSettings({ ...ctx, fs });
    expect(existing.tabletReadingDefaultsApplied).toBeUndefined();
    existing.globalViewSettings.noContinuousScroll = true;
    existing.globalViewSettings.scrolledDirection = 'horizontal';
    existing.globalViewSettings.defaultFontSize = 24;
    await saveSettings(fs, existing);

    setDisplay(1219, 813);
    const upgraded = await loadSettings({ ...ctx, fs });
    expect(upgraded.globalViewSettings).toMatchObject({
      scrolled: true,
      scrolledDirection: 'vertical',
      noContinuousScroll: false,
      defaultFontSize: 24,
    });
    upgraded.globalViewSettings.scrolled = false;
    await saveSettings(fs, upgraded);
    const reopened = await loadSettings({ ...ctx, fs });
    expect(reopened.tabletReadingDefaultsApplied).toBe(true);
    expect(reopened.globalViewSettings.scrolled).toBe(false);
  });

  it.each([
    [412, 'Android'],
    [813, 'Windows NT'],
  ] as const)('retains pagination for short side %i on %s', (shortSide, os) => {
    setDisplay(1219, 813, shortSide, os);
    expect(getDefaultViewSettings(ctx).scrolled).toBe(false);
  });

  it('fits wide scroll to the font and falls back when the window is narrowed', () => {
    setDisplay(1219, 813);
    const settings = getDefaultViewSettings(ctx);
    expect(getMaxInlineSize(settings)).toBe(900);
    expect(getMaxInlineSize({ ...settings, effectiveFontSize: 22 })).toBe(1100);
    expect(getMaxInlineSize({ ...settings, maxInlineSizeManual: true, maxInlineSize: 850 })).toBe(
      850,
    );
    expect(getMaxInlineSize({ ...settings, scrolled: false })).toBe(765);
    vi.stubGlobal('innerWidth', 680);
    expect(getMaxInlineSize(settings)).toBe(680);
  });
});
