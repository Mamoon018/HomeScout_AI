/** Real packaged-extension sample/checks. Requires the loopback sample backend and Vite HTTPS.
 * Uses the existing isolated Playwright installation; no production login or keys.
 * --preview keeps the browser open for inspection. --screenshots writes optional evidence.
 */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { readFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const extensionPath = resolve(root, 'browser-extension/dist')
const args = process.argv.slice(2)
const origin = args.includes('--origin') ? args[args.indexOf('--origin') + 1] : 'https://localhost:5173'
const section = (name, value) => console.log(`\n=== ${name} ===\n${JSON.stringify(value, null, 2)}`)
const check = (condition, message) => { if (!condition) throw new Error(message) }
const manifest = JSON.parse(await readFile(resolve(extensionPath, 'manifest.json'), 'utf8'))
const extensionId = manifest.key ? [...createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest().subarray(0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('').replace(/[0-9a-f]/g, c => String.fromCharCode(97 + parseInt(c, 16))) : null
const seededText = args.includes('--sample') ? await new Promise(resolveInput => { let value = ''; process.stdin.on('data', chunk => { value += chunk }); process.stdin.on('end', () => resolveInput(value)) }) : ''
const intent = seededText ? JSON.parse(seededText) : { idempotency_key: crypto.randomUUID(), input: { version: 1, requirements: 'A two-room apartment in Leipzig near a tram stop, with a balcony, under 1,300 euros warm rent.', target_sites: ['Sample Housing Leipzig'] } }
const profile = resolve(root, '.tmp/extension-browser-profile')
await mkdir(profile, { recursive: true })
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: !args.includes('--preview'), ignoreHTTPSErrors: true,
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`], viewport: { width: 1440, height: 1000 },
})
let exitCode = 0
try {
  let worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 20000 })
  const actualId = new URL(worker.url()).hostname
  check(!extensionId || actualId === extensionId, 'Loaded extension ID differs from build key')
  section('Packaged browser', { browser: context.browser()?.version(), extension_id: actualId, origin })
  const trail = []
  const listen = target => target.on('console', message => { const text = message.text(); if (text.startsWith('{') && text.includes('apartment.extension.')) { try { trail.push(JSON.parse(text)) } catch { /* non-JSON console record */ } } })
  listen(worker)
  const page = await context.newPage()
  const errors = []; page.on('pageerror', error => errors.push(error.message))
  await page.goto(origin + '/api/__sample/session')
  const cookies = await context.cookies(origin)
  const cookie = cookies.find(item => item.name === 'access_token')
  check(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'Strict', 'Fixture must use existing Secure HttpOnly Strict cookie policy')
  await page.goto(origin + '/apartment_search')
  await page.getByRole('heading', { name: /Your next home/ }).waitFor()
  section('Prepared app', { title: await page.title(), secure_cookie: true, httponly_cookie: true, same_site: cookie.sameSite })
  if (args.includes('--screenshots')) {
    const output = resolve(root, '.playwright-mcp/apartment-extension'); await mkdir(output, { recursive: true })
    await page.screenshot({ path: resolve(output, 'ready.png'), fullPage: true })
  }
  // Seed the prior frontend-capture handoff; call this increment's real adapter only.
  const result = await page.evaluate(async ({ id, intent }) => {
    const { createBrowserExtensionAdapter } = await import('/src/features/apartment-search/api/browserExtensionAdapter.ts')
    window.__sampleAdapter = createBrowserExtensionAdapter(id)
    return await window.__sampleAdapter.initiate(intent)
  }, { id: actualId, intent })
  section('Validated confirmation', result)
  check(result.ok, 'Expected authenticated extension creation success')
  let saved = await worker.evaluate(async key => (await chrome.storage.session.get('initiation:' + key))['initiation:' + key], intent.idempotency_key)
  section('Saved exact reference', saved && { phase: saved.phase, reference: saved.reference, received: saved.received, submissions: saved.submissions })
  check(saved && !saved.received && isDeepStrictEqual(saved.reference, result.value), 'Reference must be persisted before receipt')
  await page.evaluate(({ key, taskId }) => window.__sampleAdapter.acknowledge(key, taskId), { key: intent.idempotency_key, taskId: result.value.task_id })
  await page.waitForFunction(async key => {
    // Browser page cannot inspect extension storage. Wait via driver below instead.
    return Boolean(key)
  }, intent.idempotency_key)
  for (let count = 0; count < 50; count++) {
    saved = await worker.evaluate(async key => (await chrome.storage.session.get('initiation:' + key))['initiation:' + key], intent.idempotency_key)
    if (saved.received) break
    await page.waitForTimeout(100)
  }
  check(saved.received, 'Matching frontend receipt must be committed')
  section('Receipt and alarm cleanup', { received: saved.received, alarms: await worker.evaluate(() => chrome.alarms.getAll()) })
  section('Diagnostic trail', trail)
  // Cancel the sample through the existing frontend-owned route to prepare UI checks.
  await page.evaluate(async taskId => fetch('/api/apartment-search/tasks/' + taskId + '/cancel', { method: 'POST', credentials: 'include' }), result.value.task_id)
  await page.evaluate(() => window.__sampleAdapter.disconnect())
  if (args.includes('--checks')) {
    await page.reload()
    const start = page.getByRole('button', { name: 'Start Search', exact: true })
    check(await start.isEnabled(), 'Real adapter/sample input must be wired into app composition')
    await start.evaluate(button => { button.click(); button.click() })
    await page.getByRole('heading', { name: 'Search in progress', exact: true }).waitFor()
    const handoff = await page.evaluate(() => JSON.parse(sessionStorage.getItem('homescout.apartment.initiation.v1')))
    section('Controller adoption and direct polling', { key: handoff.idempotency_key })
    await page.reload()
    await page.getByRole('heading', { name: 'Search in progress', exact: true }).waitFor()
    const reloaded = await worker.evaluate(async key => (await chrome.storage.session.get('initiation:' + key))['initiation:' + key], handoff.idempotency_key)
    check(reloaded.submissions === 1 && reloaded.received, 'Reload must adopt saved identity without creation')
    if (args.includes('--screenshots')) {
      const output = resolve(root, '.playwright-mcp/apartment-extension'); await mkdir(output, { recursive: true })
      await page.screenshot({ path: resolve(output, 'active.png'), fullPage: true })
      await page.setViewportSize({ width: 390, height: 844 })
      check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Mobile page must not overflow horizontally')
      await page.screenshot({ path: resolve(output, 'mobile.png'), fullPage: true })
      await page.setViewportSize({ width: 1440, height: 1000 })
    }
    await page.getByRole('button', { name: 'Cancel search', exact: true }).click()
    await page.getByRole('heading', { name: 'Search cancelled', exact: true }).waitFor()
    section('Reload and cancellation', { submissions: reloaded.submissions, received: reloaded.received, outcome: 'cancelled' })
    // Unknown identity seeded after the upstream capture stage, before submission.
    const recoveryIntent = { ...intent, idempotency_key: crypto.randomUUID() }
    // Exact requester metadata comes from the earlier actual sender binding in the ledger.
    const requesterTab = reloaded.tabId
    check(Number.isInteger(requesterTab), 'Actual requesting tab identity required')
    await worker.evaluate(async ({ intent, origin, tabId }) => {
      await chrome.storage.session.set({ ['initiation:' + intent.idempotency_key]: { intent, origin, tabId, phase: 'submitting', reference: null, received: false, outcome: null,
        submissions: 1, deliveries: 0, nextDue: Date.now() + 60000, recovery: 'active' } })
      await chrome.alarms.create('apartment:' + intent.idempotency_key, { when: Date.now() + 60000 })
    }, { intent: recoveryIntent, origin, tabId: requesterTab })
    const cdp = await context.newCDPSession(page)
    await cdp.send('ServiceWorker.enable')
    const versionEvent = new Promise(resolveVersion => cdp.on('ServiceWorker.workerVersionUpdated', event => { const version = event.versions.find(item => item.scriptURL === worker.url() && item.runningStatus === 'running'); if (version) resolveVersion(version) }))
    await cdp.send('ServiceWorker.startWorker', { scopeURL: `chrome-extension://${actualId}/` })
    const version = await Promise.race([versionEvent, new Promise((_, reject) => setTimeout(() => reject(new Error('Worker version discovery timed out')), 10000))])
    await cdp.send('ServiceWorker.stopWorker', { versionId: version.versionId })
    // Alarm, not an open debugging session, must wake the worker.
    await cdp.detach()
    section('Worker terminated; awaiting real recovery alarm', { key: recoveryIntent.idempotency_key })
    await page.waitForTimeout(61000)
    worker = context.serviceWorkers().find(item => new URL(item.url()).hostname === actualId) ?? await context.waitForEvent('serviceworker', { timeout: 15000 })
    const recovered = await worker.evaluate(async key => (await chrome.storage.session.get('initiation:' + key))['initiation:' + key], recoveryIntent.idempotency_key)
    check(recovered.reference && recovered.submissions === 2, 'Alarm must replay unknown identity using saved request')
    section('Real alarm recovery', { phase: recovered.phase, submissions: recovered.submissions, task_id: recovered.reference.task_id })
    if (args.includes('--screenshots')) {
      const output = resolve(root, '.playwright-mcp/apartment-extension'); await mkdir(output, { recursive: true })
      await page.screenshot({ path: resolve(output, 'preview.png'), fullPage: true })
    }
  }
  check(errors.length === 0, 'Page runtime errors: ' + errors.join('; '))
  section('Result', { success: true, runtime_errors: errors })
  if (args.includes('--preview')) {
    console.log('Preview remains open. Close the browser to finish.')
    await new Promise(resolveClose => context.once('close', resolveClose))
  }
} catch (error) {
  section('Failure', { exception: error.name, stage: 'browser_sample', message: error.message }); exitCode = 1
} finally { await context.close() }
process.exitCode = exitCode
