/** Check the served Docker page without starting a task or calling an LLM. */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const origin = process.env.APARTMENT_FRONTEND_ORIGIN ?? 'https://localhost:8443'
const output = resolve(import.meta.dirname, '../../.playwright-mcp/apartment-search-page')
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ channel: 'chromium', headless: true })
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } })
  // No external requests or workflow API requests are needed to verify the composer.
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort()
  })
  const page = await context.newPage()
  await page.goto(`${origin}/apartment_search`)
  const start = page.getByRole('button', { name: 'Start Search', exact: true })
  await start.waitFor()
  assert.equal(await start.isDisabled(), true)
  await page.getByLabel('Your requirements').fill('A shared apartment in Berlin for two people under €1200')
  await page.getByRole('radio', { name: 'WG-Gesucht', exact: true }).check()
  assert.equal(await page.getByRole('radio', { name: 'Apartments.com', exact: true }).isChecked(), false)
  assert.equal(await start.isEnabled(), true, 'Configured frontend must enable search for valid requirements')
  await page.screenshot({ path: resolve(output, 'desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await start.isEnabled(), true)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.screenshot({ path: resolve(output, 'mobile.png'), fullPage: true })
  const result = { ok: true, startEnabled: true, exclusiveSiteSelection: true, mobileOverflow: false, taskStarted: false, liveLlmCalls: false }
  await writeFile(resolve(output, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally { await browser.close() }
