import { ViewSettings } from '@/types/book';
import { isAndroidTablet } from './tablet';
import { getRenderedFontSize } from '@/utils/style';

export const getMaxInlineSize = (viewSettings: ViewSettings) => {
  const isVertical = viewSettings.vertical;
  const screenWidth = window.innerWidth;
  const screenHeight = window.innerHeight;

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
  return Math.round(Math.min(Math.max(fontSize * (wideScroll ? 40 : 34), 640), 1150));
};

export const getDefaultMaxInlineSize = () => {
  if (typeof window === 'undefined') return 800;

  const screenWidth = window.innerWidth;
  const screenHeight = window.innerHeight;
  return screenWidth < screenHeight ? Math.max(screenWidth, 800) : 800;
};

export const getDefaultMaxBlockSize = () => {
  if (typeof window === 'undefined') return 1440;

  const screenWidth = window.innerWidth;
  const screenHeight = window.innerHeight;
  return Math.max(screenWidth, screenHeight, 1440);
};
