import { chromium } from 'playwright'

const url = process.argv[2] || 'http://127.0.0.1:8200/ui/'
const executablePath = process.env.CHROME_PATH
const browser = await chromium.launch(executablePath ? { executablePath } : {})
const page = await browser.newPage({ locale: 'zh-CN', colorScheme: 'dark' })
const started = Date.now()
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 })
await page.waitForSelector('[role="tablist"]', { timeout: 15000 })
const firstInteractiveMs = Date.now() - started
console.log(JSON.stringify({ url, firstInteractiveMs }))
await browser.close()
