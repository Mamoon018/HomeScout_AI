/** Real extension UI -> worker -> inactive-tab CDP -> refreshed artifacts. */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/feedback-probe')
await mkdir(output, { recursive: true })
await mkdir(resolve(root, '.tmp/background-probe-profile'), { recursive: true })
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  response.end(`<!doctype html><title>Feedback fixture</title><div style="height:1200px">${request.url === '/next' ? 'Navigated page' : 'Feedback page'}</div><form onsubmit="event.preventDefault();document.querySelector('#submitted').textContent='submitted '+event.isTrusted"><input id="query" aria-label="Search query" value="initial"><button id="go" type="button" onclick="document.querySelector('#clicked').textContent='clicked '+event.isTrusted">Apply</button><select id="size" onchange="document.querySelector('#selected').textContent=this.value"><option value="studio">Studio</option><option value="one">One bedroom</option></select><a id="next" href="/next">Next page</a><p id="echo"></p><p id="clicked"></p><p id="submitted"></p><p id="selected"></p></form><script>document.querySelector('#query').addEventListener('input',event=>document.querySelector('#echo').textContent=event.target.value+' trusted='+event.isTrusted)</script>`)
})
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
const origin = `http://127.0.0.1:${server.address().port}`
let context
try {
  context = await chromium.launchPersistentContext(await mkdtemp(resolve(root, '.tmp/background-probe-profile/feedback-')), { channel: 'chromium', headless: true, viewport: { width: 1440, height: 1000 }, args: [`--disable-extensions-except=${resolve(root, 'browser-extension/dist-background-probe')}`, `--load-extension=${resolve(root, 'browser-extension/dist-background-probe')}`] })
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  const extensionId = new URL(worker.url()).hostname
  const control = await context.newPage()
  await control.goto(`chrome-extension://${extensionId}/background-probe.html?fixture=${encodeURIComponent(origin)}`)
  await control.locator('#search').uncheck()
  const work = await context.newPage()
  await work.goto('data:text/html,<textarea id="work" autofocus></textarea>')
  const active = () => worker.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id)
  const activeBefore = await active()
  await control.locator('#run').click()
  await control.locator('#feedback-panel').waitFor({ state: 'visible', timeout: 30000 })
  const initial = await control.locator('#diagnostics').evaluate(async link => (await fetch(link.href)).json())
  assert.equal(initial.build, 'page-checkpoints-v17')
  assert(initial.feedbackSession)
  const target = context.pages().find(page => page.url().startsWith(origin))
  assert(target)
  const observation = async () => control.locator('#feedback-download').evaluate(async link => { link.click(); return (await fetch(link.href)).json() })
  const id = async name => {
    const line = (await observation()).elements.content.split('\n').find(line => new RegExp(`id=${name}(?:[ >]|$)`).test(line))
    assert(line, `No indexed element ${name}`)
    return Number(line.match(/\[(\d+)\]/)[1])
  }
  async function send(command, error) {
    await control.locator('#feedback-input').fill(typeof command === 'string' ? command : JSON.stringify(command))
    await control.locator('#feedback-send').click()
    await control.waitForFunction(() => !document.querySelector('#feedback-send').disabled, { timeout: 20000 })
    const status = await control.locator('#feedback-status').textContent()
    assert(error ? status.includes(error) : status.includes('Action completed'), status)
  }
  console.log('Initial screenshot ready; checking that feedback still works after 31 seconds.')
  await work.locator('#work').pressSequentially('work remains here')
  await new Promise(resolveWait => setTimeout(resolveWait, 31000))
  assert(await control.locator('#feedback-send').isEnabled())
  await send({ action: 'type', element_id: await id('query'), value: 'laptop' })
  assert.equal(await target.locator('#query').inputValue(), 'laptop')
  assert.equal(await target.locator('#echo').textContent(), 'laptop trusted=true')
  const typed = await observation()
  assert(typed.domSnapshot.documents.length && typed.accessibilityTree.nodes.length && typed.readableText.includes('laptop'))
  assert.notEqual(typed.elements.captureId, initial.elements.captureId)
  await send('{', 'Feedback error:')
  await send({ action: 'type', element_id: await id('query'), value: 'desktop' })
  assert.equal(await target.locator('#query').inputValue(), 'desktop')
  await send({ action: 'click', element_id: await id('go') })
  assert.equal(await target.locator('#clicked').textContent(), 'clicked true')
  await send({ action: 'select', element_id: await id('size'), value: 'one' })
  assert.equal(await target.locator('#selected').textContent(), 'one')
  await send({ action: 'press', element_id: await id('query'), key: 'Enter' })
  assert.equal(await target.locator('#submitted').textContent(), 'submitted true')
  const staleId = await id('query')
  await target.locator('#query').evaluate(node => node.replaceWith(node.cloneNode(true)))
  await send({ action: 'type', element_id: staleId, value: 'wrong' }, 'indexed element was replaced')
  assert.equal(await target.locator('#query').inputValue(), 'desktop')
  await send({ action: 'type', element_id: await id('query'), value: '' })
  assert.equal(await target.locator('#query').inputValue(), '')
  await send({ action: 'click', element_id: await id('next') })
  assert.equal(target.url(), `${origin}/next`)
  assert((await observation()).readableText.includes('Navigated page'))
  // The target may be at the top after navigation; scroll then reacquire IDs.
  await send({ action: 'scroll', direction: 'down', pixels: 2000 })
  await send({ action: 'type', element_id: await id('query'), value: 'after navigation' })
  assert.equal(await target.locator('#query').inputValue(), 'after navigation')
  assert.equal(await target.locator('#playwright-highlight-container').count(), 0)
  assert.equal(await active(), activeBefore)
  assert.equal(await work.locator('#work').inputValue(), 'work remains here')
  const payload = await observation()
  await writeFile(resolve(output, 'last-observation.json'), JSON.stringify(payload, null, 2))
  await writeFile(resolve(output, 'last-observation.png'), Buffer.from(payload.screenshot.split(',')[1], 'base64'))
  console.log('Repeated actions, stale-element recovery, navigation, downloads and background checks passed; checking 60-second inactivity expiry.')
  await new Promise(resolveWait => setTimeout(resolveWait, 61500))
  await control.waitForFunction(() => document.querySelector('#feedback-send').disabled, { timeout: 10000 })
  const expired = await control.locator('#feedback-status').textContent()
  assert(/ended|timed out/.test(expired), expired)
  const late = await control.evaluate(async ({ id, tabId }) => chrome.runtime.sendMessage({ kind: 'background-probe:feedback', operation: 'action', sessionId: id, tabId, feedback: { action: 'click', element_id: 0 } }), { id: initial.feedbackSession.id, tabId: initial.tabId })
  assert.equal(late.ok, false)
  assert(!target.isClosed())
  const report = { ok: true, build: initial.build, waitedBeforeFeedbackMs: 31000, inactivityTimeoutVerified: true, rounds: 11, typingPreserved: true, backgroundPreserved: true, staleElementRejected: true, navigationRecovered: true }
  await writeFile(resolve(output, 'result.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally { if (context) await context.close(); await new Promise(resolveClose => server.close(resolveClose)) }
