import { getOSPlatform } from './misc';

// Device policy follows the display, including when the reader is in split screen.
export const isAndroidTablet = () =>
  typeof window !== 'undefined' &&
  Math.min(window.screen.width, window.screen.height) >= 600 &&
  getOSPlatform() === 'android';
