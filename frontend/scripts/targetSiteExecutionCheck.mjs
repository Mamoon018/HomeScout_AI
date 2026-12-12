/** Packaged original extension + existing frontend + real authenticated sample backend.
 * Default uses a deterministic apartments.com page fixture; --live uses the actual site.
 */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const extensionPath = resolve(root, 'browser-extension/dist')
const origin = 'https://localhost:5173'
const fixture = !process.argv.includes('--live')
const receiptOnly = process.argv.includes('--receipt-only')
let fixtureServer
let fixturePort
if (fixture) {
  fixtureServer = createServer({ key: await readFile(resolve(root, 'backend/certs/localhost+1-key.pem')), cert: await readFile(resolve(root, 'backend/certs/localhost+1.pem')) }, (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    response.end('<!doctype html><title>Apartment capture fixture</title><h1>Find your next apartment</h1><label for="search">City</label><input id="search" placeholder="Search by Location"><button>Search apartments</button><a href="#rentals">View rentals</a><script>setTimeout(()=>{const old=document.getElementById("search");old.replaceWith(old.cloneNode(true))},600)</script>')
  })
  await new Promise(resolveListen => fixtureServer.listen(0, '127.0.0.1', resolveListen))
  fixturePort = fixtureServer.address().port
}
const profileRoot = resolve(root, '.tmp/extension-browser-profile')
await mkdir(profileRoot, { recursive: true })
const context = await chromium.launchPersistentContext(await mkdtemp(resolve(profileRoot, 'capture-')), {
  channel: 'chromium', headless: true, ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 },
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, '--ignore-certificate-errors', ...(fixture ? [`--host-resolver-rules=MAP www.apartments.com 127.0.0.1:${fixturePort}`, '--no-proxy-server'] : [])],
})
const check = (condition, message) => { if (!condition) throw new Error(message) }
try {
  let worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  const events = []
  worker.on('console', message => {
    try { const entry = JSON.parse(message.text()); if (entry.event?.startsWith('apartment.extension.')) events.push(entry) } catch { /* Not a structured extension event. */ }
    if (message.type() === 'error') console.log('worker:', message.text())
  })
  const extensionId = new URL(worker.url()).hostname
  const page = await context.newPage()
  const runtimeErrors = []
  page.on('pageerror', error => runtimeErrors.push(error.message))
  if (receiptOnly) {
    // Isolated seeded task reference: exercise the real recovery/receipt/capture path
    // without changing the running frontend's proxy or creating a backend task.
    const intent = { idempotency_key: crypto.randomUUID(), input: { version: 1, requirements: 'A two-room apartment in New York near a subway, under $2,500 per month.', target_sites: ['https://www.apartments.com/'] } }
    const reference = { task_id: crypto.randomUUID(), state: 'collecting', stage: 'Collecting listings', updated_at: '2026-12-12T12:00:00.000001Z' }
    await page.route('**/api/apartment-search/tasks/**/status', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ state: reference.state, stage: reference.stage, updated_at: reference.updated_at }) }))
    await page.goto(origin + '/apartment_search')
    await page.evaluate(intent => sessionStorage.setItem('homescout.apartment.initiation.v1', JSON.stringify(intent)), intent)
    await worker.evaluate(async ({ intent, reference, origin }) => {
      const tab = (await chrome.tabs.query({})).find(tab => tab.url?.startsWith(origin + '/apartment_search'))
      if (!tab) throw new Error('Frontend tab not found')
      await chrome.storage.session.set({ ['initiation:' + intent.idempotency_key]: { intent: { idempotency_key: intent.idempotency_key }, origin, tabId: tab.id,
        phase: 'confirmed', reference, received: false, outcome: { ok: true, value: reference }, submissions: 1, deliveries: 0, nextDue: Date.now() + 60000, recovery: 'active' } })
    }, { intent, reference, origin })
    await page.reload()
  } else {
    await page.goto(origin + '/api/__sample/session')
    await page.goto(origin + '/apartment_search')
    await page.getByLabel('Your requirements').fill('A two-room apartment in New York near a subway, under $2,500 per month.')
    check(await page.getByRole('radio', { name: 'Apartments.com' }).isChecked(), 'Expected one selected website')
    await page.getByRole('button', { name: 'Start Search', exact: true }).click()
  }
  await page.waitForTimeout(3000)
  console.log('Opened pages:', await Promise.all(context.pages().map(async item => ({ url: item.url(), title: await item.title(), controls: await item.locator('input,button,a').count() }))))
  const image = page.getByAltText('Annotated target website with numbered interactive elements')
  try { await image.waitFor({ timeout: 60000 }) }
  catch (error) {
    console.log('Frontend:', await page.locator('main').innerText())
    console.log('Browser pages:', await Promise.all(context.pages().map(async item => ({ url: item.url(), title: await item.title(), controls: await item.locator('input,button,a').count() }))))
    console.log('Worker state:', await worker.evaluate(async () => ({ ledger: Object.values(await chrome.storage.session.get(null)).map(record => ({ phase: record.phase, received: record.received, task_id: record.reference?.task_id })), alarms: await chrome.alarms.getAll(), tabs: (await chrome.tabs.query({})).map(tab => ({ id: tab.id, status: tab.status, title: tab.title, url: tab.url })) })))
    throw error
  }
  console.log('Capture displayed')
  const readStored = () => worker.evaluate(async () => {
    const records = Object.values(await chrome.storage.session.get(null)).filter(record => record?.reference)
    const ledger = records[0]
    const db = await new Promise((resolveDb, reject) => { const r = indexedDB.open('homescout-apartment-execution', 1); r.onsuccess = () => resolveDb(r.result); r.onerror = () => reject(r.error) })
    const read = name => new Promise(resolveRead => { const r = db.transaction(name).objectStore(name).get(ledger.reference.task_id); r.onsuccess = () => resolveRead(r.result) })
    const input = await read('task_inputs'); const capture = await read('captures')
    const map = capture.compact_element_map ? JSON.parse(await capture.compact_element_map.text()) : null
    db.close()
    return { ledger, input, capture: { ...capture, compact_element_map: undefined }, map }
  })
  let stored = await readStored()
  const countEvent = name => events.filter(event => event.event === 'apartment.extension.' + name && event.task_id === stored.capture.task_id).length
  check(countEvent('frontend_task_confirmation_sent') === 1 && countEvent('frontend_task_id_receipt_received') === 1, 'Expected exactly one receipt for the initial confirmation delivery')
  check(countEvent('frontend_task_id_receipt_saved') === 1 && countEvent('frontend_task_inputs_saved_in_indexeddb') === 1, 'Expected receipt and inputs to be persisted once')
  console.log('IndexedDB capture and file read back')
  check(stored.ledger.intent.input === undefined, 'User inputs leaked into initiation')
  check(stored.ledger.received && stored.input.input.requirements.includes('New York'), 'Receipt inputs were not persisted')
  check(stored.capture.status === 'completed', 'Capture did not complete')
  check(stored.input.task_id === stored.capture.task_id && stored.map.ss_id === stored.capture.ss_id, 'Stored task/screenshot/map identities differ')
  check(stored.map.data.content.includes('['), 'Compact element map has no numbered controls')
  check(await image.getAttribute('src') === stored.capture.annotated_screenshot, 'Frontend image differs from committed screenshot')
  check(!await page.getByText('PageController.getBrowserState', { exact: true }).count(), 'Map contents leaked into UI')
  check(await page.getByText(stored.capture.compact_element_map_file, { exact: true }).count() === 1, 'Expected only the map filename')
  check(!await worker.evaluate(async id => (await chrome.tabs.get(id)).active, stored.capture.tab_id), 'Execution tab stole activation')
  const screenshots = resolve(root, '.playwright-mcp/apartment-extension')
  await mkdir(screenshots, { recursive: true })
  await page.screenshot({ path: resolve(screenshots, fixture ? 'target-site-fixture.png' : 'target-site-live.png'), fullPage: true })
  // Stop the actual worker. Reload must wake it and retrieve committed IDB data,
  // rather than opening another execution tab or taking a fresh screenshot.
  const before = stored.capture
  const cdp = await context.newCDPSession(page)
  await cdp.send('ServiceWorker.enable')
  const versionEvent = new Promise(resolveVersion => cdp.on('ServiceWorker.workerVersionUpdated', event => {
    const version = event.versions.find(item => item.scriptURL === worker.url() && item.runningStatus === 'running')
    if (version) resolveVersion(version)
  }))
  await cdp.send('ServiceWorker.startWorker', { scopeURL: `chrome-extension://${extensionId}/` })
  const version = await Promise.race([versionEvent, new Promise((_, reject) => setTimeout(() => reject(new Error('Worker discovery timed out')), 10000))])
  const stopped = new Promise(resolveStopped => cdp.on('ServiceWorker.workerVersionUpdated', event => {
    if (event.versions.some(item => item.versionId === version.versionId && item.runningStatus === 'stopped')) resolveStopped(true)
  }))
  await cdp.send('ServiceWorker.stopWorker', { versionId: version.versionId })
  await Promise.race([stopped, new Promise((_, reject) => setTimeout(() => reject(new Error('Worker did not stop')), 10000))])
  await cdp.detach()
  console.log('Stopped worker; reloading existing page')
  await page.reload()
  await image.waitFor({ timeout: 20000 })
  worker = context.serviceWorkers().find(item => new URL(item.url()).hostname === extensionId) ?? await context.waitForEvent('serviceworker', { timeout: 20000 })
  stored = await readStored()
  check(stored.capture.ss_id === before.ss_id && stored.capture.tab_id === before.tab_id, 'Reload repeated browser execution')
  check(stored.capture.annotated_screenshot === before.annotated_screenshot, 'Reload changed the stored capture')
  check(runtimeErrors.length === 0, 'Frontend runtime errors: ' + runtimeErrors.join('; '))
  console.log(JSON.stringify({ passed: true, fixture, receiptOnly, extensionId, task_id: stored.capture.task_id, ss_id: stored.capture.ss_id, status: stored.capture.status, map_file: stored.capture.compact_element_map_file, receipts_per_initial_delivery: 1, worker_restart: 'passed', execution_tab_inactive: true }))
} finally { await context.close(); fixtureServer?.close() }
