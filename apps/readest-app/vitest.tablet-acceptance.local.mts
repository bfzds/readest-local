import { playwright } from '@vitest/browser-playwright';
import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vitest.browser.config.mts';

export default mergeConfig(base, defineConfig({
  test: {
    browser: {
      provider: playwright({
        launchOptions: { channel: 'chrome' },
        contextOptions: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 },
      }),
    },
  },
}));
