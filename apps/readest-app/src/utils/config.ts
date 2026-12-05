import { ViewSettings } from '@/types/book';
import { isAndroidTablet } from './tablet';
import { getRenderedFontSize } from '@/utils/style';

type ViewSize = { width: number; height: number };

export const getMaxInlineSize = (viewSettings: ViewSettings, size?: ViewSize) => {
  const isVertical = viewSettings.vertical || viewSettings.writingMode?.includes('vertical');
  const screenWidth = size?.width ?? window.innerWidth;
  const screenHeight = size?.height ?? window.innerHeight;

  if (isVertical) return Math.max(screenWidth, screenHeight, 720, viewSettings.maxInlineSize);
  if (viewSettings.maxInlineSizeManual) return viewSettings.maxInlineSize;

  // In wide tablet scroll, 40 full-width glyphs at the default mobile font
  // occupy 900 of 1219 CSS pixels. Foliate centers and shrinks the column.
  const fontSize = getRenderedFontSize(viewSettings);
  const wideScroll =
    viewSettings.scrolled &&
    viewSettings.scrolledDirection !== 'horizontal' &&
    screenWidth >= 960 &&
    screenWidth > screenHeight &&
    isAndroidTablet();
  return Math.round(Math.min(Math.max(fontSize * (wideScroll ? 40 : 34), 640), 1150, screenWidth));
};

export function applyReadingLayout(renderer: HTMLElement, settings: ViewSettings, size: ViewSize) {
  if (size.width <= 0 || size.height <= 0) return;
  const vertical = settings.vertical || settings.writingMode?.includes('vertical');
  const minColumnWidth = Math.max(420, 22 * getRenderedFontSize(settings));
  const availableColumns = Math.max(1, Math.floor(size.width / minColumnWidth));
  const columns = vertical
    ? settings.maxColumnCount
    : Math.min(settings.maxColumnCount, availableColumns);
  const attributes = {
    'max-inline-size': `${getMaxInlineSize(settings, size)}px`,
    'max-column-count': String(columns),
  };
  for (const [key, value] of Object.entries(attributes)) {
    if (renderer.getAttribute(key) !== value) renderer.setAttribute(key, value);
  }
}

export function getDefaultMaxInlineSize() {
  if (typeof window === 'undefined') return 800;

  const screenWidth = window.innerWidth;
  const screenHeight = window.innerHeight;
  return screenWidth < screenHeight ? Math.max(screenWidth, 800) : 800;
}

export function getDefaultMaxBlockSize() {
  if (typeof window === 'undefined') return 1440;

  const screenWidth = window.innerWidth;
  const screenHeight = window.innerHeight;
  return Math.max(screenWidth, screenHeight, 1440);
}
