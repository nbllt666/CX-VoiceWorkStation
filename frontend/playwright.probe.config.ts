import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { defineConfig, devices } from '@playwright/test'

const fallbackChromium = join(
  homedir(),
  'AppData',
  'Local',
  'ms-playwright',
  'chromium-1234',
  'chrome-win64',
  'chrome.exe',
)
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ||
  (existsSync(fallbackChromium) ? fallbackChromium : undefined)

export default defineConfig({
  testDir: './e2e',
  testMatch: /probe-user-flow(-\d+)?\.probe\.ts/,
  workers: 1,
  reporter: [['list']],
  use: {
    locale: 'zh-CN',
    colorScheme: 'dark',
    launchOptions: executablePath ? { executablePath } : {},
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
