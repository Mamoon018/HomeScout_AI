/** Seeded handoff through the packaged ORIGINAL extension and production frontend.
 * Invoked by apartment_ui_action_sample_run.py. No task initiation/capture workflow runs.
 */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from 'esbuild'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const input = await new Promise(resolveInput => { let value = ''; process.stdin.on('data', chunk => { value += chunk }); process.stdin.on('end', () => resolveInput(JSON.parse(value))) })
const section = (name, value) => console.log(`\n=== ${name} ===\n${JSON.stringify(value, null, 2)}`)
const check = (condition, message) => { if (!condition) throw new Error(message) }
const profileRoot = resolve(root, '.tmp/extension-browser-profile')
await mkdir(profileRoot, { recursive: true })
const context = await chromium.launchPersistentContext(await mkdtemp(resolve(profileRoot, 'ui-action-')), {
  channel: 'chromium', headless: true, ignoreHTTPSErrors: true,
  args: [`--disable-extensions-except=${input.extension_dir}`, `--load-extension=${input.extension_dir}`, '--ignore-certificate-errors',
    `--host-resolver-rules=MAP www.apartments.com 127.0.0.1:${new URL(input.origin).port}`, '--no-proxy-server'],
})
try {
  section('Browser started', { origin: input.origin })
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  const events = []
  worker.on('console', message => { try {
    const event = JSON.parse(message.text())
    if (event.event?.startsWith('sample.')) section('Seeded browser diagnostic', event)
    if (event.event?.startsWith('apartment.extension.')) {
      events.push(event)
      if (event.event.includes('ui_action') || event.event.includes('frontend_action')) section('Action transport event', event)
    }
  } catch { /* Non-structured browser diagnostic. */ } })
  await context.addCookies([{ name: 'access_token', value: input.token, url: input.origin, secure: true, httpOnly: true, sameSite: 'Strict' }])
  const page = await context.newPage()
  await page.goto(input.origin + '/sample-blank')
  section('HTTPS fixture opened', { origin: input.origin })
  const tabId = await worker.evaluate(async origin => (await chrome.tabs.query({})).find(tab => tab.url === origin + '/sample-blank').id, input.origin)
  const executionTab = await worker.evaluate(async () => await chrome.tabs.create({ url: 'https://www.apartments.com/', active: false }))
  const executionPage = await context.waitForEvent('page', { timeout: 1000 }).catch(() => context.pages().find(item => item.url().startsWith('https://www.apartments.com/')))
  check(executionPage, 'Fixture execution page was not created')
  await executionPage.waitForLoadState('load')
  const source = (await build({ entryPoints: [resolve(root, 'frontend/scripts/screenshotTagger.ts')], bundle: true, write: false, format: 'iife', target: 'chrome116' })).outputFiles[0].text
  // Prepare the dependency's indexed fixture state as the previous capture's handoff.
  // No screenshot capture, task initiation, or targetSiteExecution mechanism is called.
  const elements = await worker.evaluate(async ({ id, source }) => {
    const target = { tabId: id }
    await chrome.debugger.attach(target, '1.3')
    try {
      const tree = await chrome.debugger.sendCommand(target, 'Page.getFrameTree')
      const world = await chrome.debugger.sendCommand(target, 'Page.createIsolatedWorld', { frameId: tree.frameTree.frame.id, worldName: 'home-scout-screenshot' })
      const evaluate = async expression => {
        const result = await chrome.debugger.sendCommand(target, 'Runtime.evaluate', { expression, contextId: world.executionContextId, awaitPromise: true, returnByValue: true })
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
        return result.result.value
      }
      await evaluate(source)
      const state = await evaluate('globalThis.__homeScoutScreenshotTagger.tag()')
      state.executionContextId = world.executionContextId
      await evaluate('globalThis.__homeScoutScreenshotTagger.clean()')
      return state
    } finally { await chrome.debugger.detach(target) }
  }, { id: executionTab.id, source })
  check(/\[8\].*<input/.test(elements.content), 'Fixture must supply an input at capture index 8')
  section('Indexed fixture handoff', { captureId: elements.captureId, has_index_8: true })
  const binding = await worker.evaluate(async ({ id, contextId }) => {
    await chrome.debugger.attach({ tabId: id }, '1.3')
    try {
      return await chrome.debugger.sendCommand({ tabId: id }, 'Runtime.evaluate', {
        expression: 'typeof globalThis.__homeScoutScreenshotTagger?.applyCapturedAction', contextId, returnByValue: true,
      })
    } finally { await chrome.debugger.detach({ tabId: id }) }
  }, { id: executionTab.id, contextId: elements.executionContextId })
  section('Captured context after debugger detach', binding)
  check(binding.result?.value === 'function', 'Captured action context was lost after debugger detach')
  const seeded = { ...input, frontend_tab_id: tabId, tab_id: executionTab.id, elements }
  await worker.evaluate(async seed => {
    const ledger = { intent: { idempotency_key: seed.key }, origin: seed.origin, tabId: seed.frontend_tab_id,
      phase: 'confirmed', reference: seed.reference, received: true, outcome: { ok: true, value: seed.reference },
      submissions: 1, deliveries: 1, nextDue: 0, recovery: 'active' }
    await chrome.storage.session.set({ ['initiation:' + seed.key]: ledger })
    const db = await new Promise((resolveDb, reject) => { const r = indexedDB.open('homescout-apartment-execution', 2); r.onsuccess = () => resolveDb(r.result); r.onerror = () => reject(r.error) })
    try {
      await new Promise((resolveTx, reject) => {
        const tx = db.transaction(['task_inputs', 'captures'], 'readwrite')
        tx.oncomplete = resolveTx; tx.onerror = () => reject(tx.error)
        tx.objectStore('task_inputs').put({ task_id: seed.task_id, key: seed.key, origin: seed.origin, frontend_tab_id: seed.frontend_tab_id, input: seed.input })
        tx.objectStore('captures').put({ task_id: seed.task_id, ss_id: seed.ss_id, status: 'completed', target_site: 'https://www.apartments.com/',
          tab_id: seed.tab_id, annotated_screenshot: 'data:image/png;base64,' + seed.png,
          compact_element_map_file: seed.ss_id + '.elements.json',
          capture_identity: { captureId: seed.elements.captureId, url: seed.elements.url, timeOrigin: seed.elements.timeOrigin, executionContextId: seed.elements.executionContextId },
          compact_element_map: new Blob([JSON.stringify({ task_id: seed.task_id, ss_id: seed.ss_id, data: seed.elements })], { type: 'application/json' }) })
      })
    } finally { db.close() }
  }, seeded)
  await page.evaluate(seed => sessionStorage.setItem('homescout.apartment.initiation.v1', JSON.stringify({ idempotency_key: seed.key, input: seed.input })), input)
  await page.goto(input.origin + '/apartment_search')
  section('Frontend recovery started', { task_id: input.task_id })
  await Promise.race([
    page.getByText('Action executed', { exact: true }).waitFor({ timeout: 70000 }),
    page.getByText('Action unavailable', { exact: true }).waitFor({ timeout: 70000 }).then(() => { throw new Error('Frontend reported action failure') }),
    page.getByText('Execution could not be confirmed', { exact: true }).waitFor({ timeout: 70000 }).then(() => { throw new Error('Frontend reported uncertain execution') }),
  ])
  const expected = 'Apartment in new York city with rent under 2500 dollars'
  check((await executionPage.locator('input').evaluateAll(nodes => nodes.map(node => node.value))).filter(value => value === expected).length === 1, 'Expected exactly one field to receive the dummy action')
  const receipt = await worker.evaluate(async seed => {
    const db = await new Promise(resolveDb => { const r = indexedDB.open('homescout-apartment-execution', 2); r.onsuccess = () => resolveDb(r.result) })
    try { return await new Promise(resolveRead => { const r = db.transaction('deliveries').objectStore('deliveries').get([seed.task_id, seed.ss_id]); r.onsuccess = () => resolveRead(r.result) }) }
    finally { db.close() }
  }, input)
  check(receipt.acknowledged && receipt.execution === 'executed', 'Expected acknowledged, executed receipt')
  check(receipt.attempts === 1 && receipt.resumeAttempts >= 1, 'Expected reconnect to resume without uploading twice')
  check(!(await worker.evaluate(async id => await chrome.tabs.get(id), executionTab.id)).active, 'Execution tab stole activation')
  section('Browser execution and frontend display', { task_id: input.task_id, ss_id: input.ss_id, status: receipt.execution, upload_attempts: receipt.attempts,
    resume_attempts: receipt.resumeAttempts, frontend: await page.getByText('Action executed', { exact: true }).innerText() })
  section('Extension diagnostics', events)
} catch (error) {
  section('Browser sample failure', { exception: error.name, message: error.message, pages: context.pages().map(page => page.url()) })
  for (const page of context.pages()) if (page.url().startsWith(input.origin)) console.log((await page.locator('body').innerText()).slice(0, 2500))
  throw error
} finally { await context.close() }
