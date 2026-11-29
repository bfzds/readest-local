import { playwright } from '@vitest/browser-playwright';
import config from './vitest.browser.config.mts';
export default { ...config, test: { ...config.test, browser: {
  ...config.test?.browser, provider: playwright({ launchOptions: { channel: 'chrome' } }),
} } };
