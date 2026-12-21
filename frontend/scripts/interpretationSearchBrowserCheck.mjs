/** Real pages and real extension adapter, with an in-browser protocol fake and
 * intercepted HTTP. All non-local traffic and unexpected APIs are blocked. No LLM. */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from 'esbuild'
import { createServer } from 'vite'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/interpretation-search')
await mkdir(output, { recursive: true })
const fixtures = await build({ entryPoints: [resolve(root, 'frontend/src/mocks/fixtures/r1Bodies.ts')], alias: { '@': resolve(root, 'frontend/src') }, bundle: true, write: false, format: 'esm' })
const { BODY, RUN_ID } = await import(`data:text/javascript;base64,${Buffer.from(fixtures.outputFiles[0].text).toString('base64')}`)
process.env.VITE_USE_MOCK_API = 'false'
process.env.VITE_APARTMENT_SEARCH_DEMO = 'false'
process.env.VITE_APARTMENT_EXTENSION_ID = 'a'.repeat(32)
// Set APARTMENT_FRONTEND_ORIGIN to check the actual Docker production build.
const servedOrigin = process.env.APARTMENT_FRONTEND_ORIGIN
const server = servedOrigin ? null : await createServer({ root: resolve(root, 'frontend'), server: { host: 'localhost', port: 5191, strictPort: true, proxy: {} } })
await server?.listen()
let browser
const results = []
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ ignoreHTTPSErrors: true, reducedMotion: 'reduce', viewport: { width: 1440, height: 1100 } })
  // Fake only the extension boundary. The app uses its production adapter and hook.
  await context.addInitScript(() => {
    const read = () => JSON.parse(sessionStorage.getItem('test.extension') ?? '{"starts":[],"recoveries":[],"receipts":[],"tasks":{}}')
    const save = value => sessionStorage.setItem('test.extension', JSON.stringify(value))
    const runtime = {
      connect() {
        let listener
        let connected = true
        return {
          onMessage: { addListener(callback) { listener = callback } },
          onDisconnect: { addListener() {} },
          disconnect() { connected = false },
          postMessage(message) {
            const ledger = read()
            if (message.kind === 'received') {
              ledger.receipts.push(message)
              save(ledger)
              return
            }
            const key = message.kind === 'initiate' ? message.intent.idempotency_key : message.key
            if (message.kind === 'initiate') {
              ledger.starts.push(key)
              ledger.tasks[key] ??= { task_id: crypto.randomUUID(), state: 'collecting', stage: 'Collecting listings', updated_at: '2026-12-21T12:00:00.000001Z' }
            } else ledger.recoveries.push(key)
            save(ledger)
            const outcome = sessionStorage.getItem('test.fail') === 'true'
              ? { ok: false, error: { kind: 'network' } }
              : { ok: true, value: ledger.tasks[key] }
            setTimeout(() => { if (connected) listener({ protocol_version: 1, kind: 'confirmation', key, outcome }) }, 20)
          },
        }
      },
    }
    Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime } })
  })
  const unexpected = []
  const errors = []
  let submissions = 0
  let cancellations = 0
  const cancelled = new Set()
  await context.route('**/*', route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/api/user_welcome') return route.fulfill({ json: { message: 'Welcome!' } })
    if (url.pathname === '/api/requirement-interpretation/runs' && request.method() === 'POST') {
      submissions++
      return route.fulfill({ status: 201, json: BODY.finished })
    }
    if (url.pathname === `/api/requirement-interpretation/runs/${RUN_ID}`) return route.fulfill({ json: BODY.finished })
    const match = url.pathname.match(/^\/api\/apartment-search\/tasks\/([^/]+)\/(status|cancel)$/)
    if (match) {
      const [, task_id, action] = match
      if (action === 'cancel') { cancellations++; cancelled.add(task_id) }
      const state = cancelled.has(task_id) ? 'cancelled' : 'collecting'
      const status = { state, stage: state === 'cancelled' ? 'Search cancelled' : 'Collecting listings', updated_at: state === 'cancelled' ? '2026-12-21T12:00:01.000001Z' : '2026-12-21T12:00:00.000001Z' }
      return route.fulfill({ json: action === 'cancel' ? { ...status, task_id } : status })
    }
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) {
      unexpected.push(`${request.method()} ${url.pathname}`)
      return route.abort()
    }
    if (url.hostname !== 'localhost') return route.abort()
    return route.continue()
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  const base = servedOrigin ? `${servedOrigin.replace(/\/$/, '')}/` : server.resolvedUrls.local[0]
  const brief = 'I need a furnished apartment in Berlin near a tram stop with a balcony and room for two people. '.repeat(6).trim()
  const start = () => page.getByRole('button', { name: 'Start Apartment Search', exact: true })
  const ledger = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('test.extension')))
  const searchReady = () => page.getByRole('button', { name: 'Cancel search', exact: true }).waitFor({ state: 'visible' })
  await page.goto(`${base}home`)
  await page.getByRole('textbox').fill(brief)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await start().waitFor()
  assert.ok(await start().isDisabled())
  assert.equal(await page.getByRole('link', { name: /Proximity Analysis/ }).count(), 0)
  await page.getByRole('radio', { name: 'WG-Gesucht', exact: true }).check()
  assert.ok(await start().isEnabled())
  await page.reload()
  await start().waitFor()
  assert.ok(await page.getByRole('radio', { name: 'WG-Gesucht', exact: true }).isChecked())
  assert.ok(await start().isEnabled())
  assert.equal(submissions, 1, 'Refresh must not re-submit interpretation')
  await page.screenshot({ path: resolve(output, 'interpretation-desktop.png'), fullPage: true })
  results.push('Brief and website survive same-tab refresh; no repeated interpretation')

  // Double click the DOM handler synchronously to exercise the navigation guard.
  await start().evaluate(node => { node.click(); node.click() })
  await page.waitForURL('**/apartment_search')
  await searchReady()
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('test.extension')).receipts.length > 0)
  let current = await ledger()
  assert.equal(current.starts.length, 1)
  assert.deepEqual(current.receipts.at(-1).input, { version: 1, requirements: brief, target_sites: ['https://www.wg-gesucht.de/'] })
  assert.equal(await page.getByLabel('Your requirements').inputValue(), brief)
  assert.ok(await page.getByRole('radio', { name: 'WG-Gesucht', exact: true }).isChecked())
  const firstKey = current.starts[0]
  await page.reload()
  await searchReady()
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('test.extension')).receipts.length > 1)
  current = await ledger()
  assert.deepEqual(current.starts, [firstKey])
  assert.ok(current.recoveries.every(key => key === firstKey))
  await page.getByRole('link', { name: 'Your workspace' }).click()
  await start().waitFor()
  await start().click()
  await searchReady()
  assert.deepEqual((await ledger()).starts, [firstKey], 'Revisiting an active search must recover it')
  await page.screenshot({ path: resolve(output, 'search-desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.screenshot({ path: resolve(output, 'search-mobile.png'), fullPage: true })
  results.push('One click auto-starts with exact input; double click, refresh and revisit reuse one initiation key; mobile fits')

  await page.getByRole('button', { name: 'Cancel search', exact: true }).click()
  await page.getByRole('heading', { name: 'Search cancelled', exact: true }).waitFor()
  assert.equal(cancellations, 1)
  results.push('Existing cancellation still works')

  await page.getByRole('link', { name: 'Your workspace' }).click()
  await start().waitFor()
  await page.getByRole('link', { name: 'Start Over', exact: true }).click()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('homescout.r1.brief.v1')), null)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('homescout.apartment.pending.v1')), null)
  assert.equal(await page.evaluate(() => sessionStorage.getItem('homescout.r1.runId')), null)
  await page.reload()
  assert.equal(await page.getByRole('textbox').inputValue(), '')
  assert.equal(await start().count(), 0)
  results.push('Start Over clears saved brief, selection and pending command; refresh stays fresh')

  // Storage failure must keep the renter on Home, without sending a command.
  const secondBrief = brief.replace('Berlin', 'Dresden')
  await page.getByRole('textbox').fill(secondBrief)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await start().waitFor()
  await page.getByRole('radio', { name: 'Apartments.com', exact: true }).check()
  await page.evaluate(() => {
    const original = Storage.prototype.setItem
    window.restoreStorage = () => { Storage.prototype.setItem = original }
    Storage.prototype.setItem = function(key, value) {
      if (key === 'homescout.apartment.pending.v1') throw new DOMException('Test storage failure', 'QuotaExceededError')
      return original.call(this, key, value)
    }
  })
  await start().click()
  await page.getByRole('alert').filter({ hasText: 'Could not save your search' }).waitFor()
  assert.ok(page.url().includes('/home'))
  assert.deepEqual((await ledger()).starts, [firstKey])
  await page.evaluate(() => { window.restoreStorage(); sessionStorage.setItem('test.fail', 'true') })
  await start().click()
  await page.waitForURL('**/apartment_search')
  await page.getByRole('button', { name: 'Retry initiation', exact: true }).waitFor()
  const retryKey = (await ledger()).starts.at(-1)
  assert.notEqual(retryKey, firstKey, 'A cancelled search must not swallow a new start command')
  await page.evaluate(() => sessionStorage.removeItem('test.fail'))
  await page.getByRole('button', { name: 'Retry initiation', exact: true }).click()
  await page.getByRole('heading', { name: 'Search in progress', exact: true }).waitFor()
  current = await ledger()
  assert.deepEqual(current.starts, [firstKey, retryKey])
  assert.equal(current.receipts.at(-1).key, retryKey)
  assert.deepEqual(current.receipts.at(-1).input, { version: 1, requirements: secondBrief, target_sites: ['https://www.apartments.com/'] })
  results.push('Storage errors prevent navigation; a new search after cancellation starts correctly; failed initiation retries the same key')

  await page.getByRole('link', { name: 'Your workspace' }).click()
  await start().waitFor()
  await page.getByRole('link', { name: 'Start Over', exact: true }).click()
  // Missing/stale run inputs cannot silently launch with another interpretation's brief.
  await page.goto(`${base}home?run=${RUN_ID}`)
  await start().waitFor()
  await page.getByRole('radio', { name: 'Apartments.com', exact: true }).check()
  assert.ok(await start().isDisabled())
  results.push('A run link without its original brief cannot launch a search')
  assert.deepEqual(unexpected, [])
  assert.deepEqual(errors, [])
  const report = { ok: true, checks: results, liveLlmCalls: false, unexpectedApiCalls: unexpected, pageErrors: errors }
  await writeFile(resolve(output, 'result.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser?.close()
  await server?.close()
}
