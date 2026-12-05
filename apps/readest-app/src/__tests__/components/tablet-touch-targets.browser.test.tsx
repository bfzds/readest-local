import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cdp, page } from 'vitest/browser';
import type {} from '@vitest/browser-playwright';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@/styles/globals.css';
import LibraryHeader from '@/app/library/components/LibraryHeader';
import TTSHighlightStyleEditor from '@/components/settings/theme/TTSHighlightStyleEditor';
import HighlightColorsEditor from '@/components/settings/theme/HighlightColorsEditor';
import ProgressBar from '@/app/reader/components/ProgressBar';
import { HIGHLIGHT_COLOR_HEX } from '@/services/constants';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (value: number) => value }));
vi.mock('@/hooks/useTrafficLight', () => ({ useTrafficLight: () => ({}) }));
vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));
vi.mock('@/store/libraryStore', () => ({ useLibraryStore: () => ({ currentBookshelf: [] }) }));
vi.mock('@/store/themeStore', () => ({ useThemeStore: () => ({ safeAreaInsets: { top: 0 } }) }));
vi.mock('@/app/library/components/ViewMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/SettingsMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ImportMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/LibrarySearchOptionsMenu', () => ({ default: () => null }));
vi.mock('@/components/WindowButtons', () => ({ default: () => null }));
vi.mock('@/app/reader/components/StatusInfo', () => ({ default: () => null }));
vi.mock('@/app/library/utils/libraryUtils.ts', () => ({
  convertPagesToTimeRemainingMinutes: () => 0,
}));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({ useMedianPageDurationSecs: () => 0 }));
type Selector = (state: object) => unknown;
const getState = (selector: Selector) =>
  selector({
    getBookData: () => ({}),
    getViewSettings: () => ({ showProgressInfo: true, marginBottomPx: 16 }),
    getView: () => ({ goToFraction: () => {} }),
  });
vi.mock('@/store/readerStore', () => ({ useReaderStore: (select: Selector) => getState(select) }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (select: Selector) => getState(select),
}));
let currentPage = 0;
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => ({ pageinfo: { current: currentPage, total: 100 } }),
}));

beforeEach(async () => {
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: true });
  document.documentElement.style.setProperty('--animation-btn', '0s');
  expect(matchMedia('(any-pointer: coarse)').matches).toBe(true);
});
afterEach(async () => {
  cleanup();
  document.documentElement.style.removeProperty('--animation-btn');
  await cdp().send('Emulation.setTouchEmulationEnabled', { enabled: false });
});

function checkTarget(button: HTMLElement) {
  const { left, right, top, bottom, width, height } = button.getBoundingClientRect();
  expect(width, button.outerHTML).toBeGreaterThanOrEqual(44);
  expect(height, button.outerHTML).toBeGreaterThanOrEqual(44);
  for (const [x, y] of [
    [left + 2, (top + bottom) / 2],
    [right - 2, (top + bottom) / 2],
    [(left + right) / 2, top + 2],
    [(left + right) / 2, bottom - 2],
  ] as const) {
    expect(button.contains(document.elementFromPoint(x, y)), button.outerHTML).toBe(true);
  }
}

it.each([360, 800])('keeps header controls individually hittable at %i px', async (width) => {
  await page.viewport(width, 800);
  const props = {
    isSelectMode: false,
    isSelectAll: false,
    onPullLibrary: vi.fn(),
    onImportBooksFromFiles: vi.fn(),
    onToggleSelectMode: vi.fn(),
    onSelectAll: vi.fn(),
    onDeselectAll: vi.fn(),
    searchQuery: 'sample',
    onSearchConfigChange: vi.fn(),
    onSearchQueryChange: vi.fn(),
    onSearchTargetChange: vi.fn(),
    searchConfig: {
      scope: 'book',
      mode: 'contains',
      matchCase: false,
      matchDiacritics: false,
    } as const,
  };
  const { rerender } = render(<LibraryHeader {...props} searchTarget='books' />);
  screen.getAllByRole('button').forEach(checkTarget);
  const input = screen.getByRole('textbox').getBoundingClientRect();
  expect(input.width).toBeGreaterThan(40);
  expect(document.elementFromPoint(input.right - 2, input.top + input.height / 2)).toBe(
    screen.getByRole('textbox'),
  );
  rerender(<LibraryHeader {...props} searchTarget='text' isSelectMode />);
  screen.getAllByRole('button').forEach(checkTarget);
});

it('keeps palette actions and delete actions independently hittable', async () => {
  await page.viewport(800, 1000);
  const { unmount } = render(
    <HighlightColorsEditor
      customHighlightColors={HIGHLIGHT_COLOR_HEX}
      userHighlightColors={[{ hex: '#123456', label: 'A' }]}
      defaultHighlightLabels={{}}
      highlightOpacity={0.3}
      onCustomHighlightColorsChange={vi.fn()}
      onUserHighlightColorsChange={vi.fn()}
      onDefaultHighlightLabelsChange={vi.fn()}
      onOpacityChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  for (const name of ['Edit color', 'Add custom color', 'Delete A', 'A', 'Done']) {
    screen.getAllByRole('button', { name }).forEach(checkTarget);
  }
  unmount();
  render(
    <TTSHighlightStyleEditor
      granularity='word'
      style='highlight'
      color='#123456'
      customColors={['#123456']}
      onColorChange={vi.fn()}
      onCustomColorsChange={vi.fn()}
      onGranularityChange={vi.fn()}
      onStyleChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  for (const name of ['Choose color', '#FFD700', '#123456', 'Delete #123456', 'Done']) {
    screen.getAllByRole('button', { name }).forEach(checkTarget);
  }
});

it.each([
  0, 40, 99,
])('keeps the whole handle hittable at page %i and passes touches elsewhere through', async (current) => {
  currentPage = current;
  await page.viewport(800, 600);
  const insets = { left: 0, right: 0, top: 0, bottom: 0 };
  render(
    <ProgressBar bookKey='sample' horizontalGap={0} contentInsets={insets} gridInsets={insets} />,
  );
  const handle = screen.getByTestId('progress-handle');
  checkTarget(handle);
  expect(getComputedStyle(handle).opacity).toBe('1');
  expect(handle.firstElementChild!.getBoundingClientRect().width).toBeGreaterThan(0);
  const strip = screen.getByTestId('progress-strip').getBoundingClientRect();
  expect(
    screen.getByTestId('progress-strip').contains(document.elementFromPoint(80, strip.bottom - 2)),
  ).toBe(false);
});
