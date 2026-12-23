import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/browser',
  outputDir: './dist-test',
  workers: 3,
  timeout: 60_000,
  use: {
    channel: process.platform === 'win32' && !process.env.UI_TEST_BROWSER_PATH ? 'msedge' : undefined,
    launchOptions: {
      // Exercise native scrollbar hit testing as in the desktop WebView.
      ignoreDefaultArgs: ['--hide-scrollbars'],
      executablePath: process.env.UI_TEST_BROWSER_PATH,
    },
  },
})
