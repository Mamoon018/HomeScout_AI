/** Exercises the extension's own background capture; Playwright only drives the test UI. */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createServer } from 'node:http'

const root = resolve(import.meta.dirname, '../..')
const extensionPath = resolve(root, 'browser-extension/dist-background-probe')
const output = resolve(root, '.playwright-mcp/background-probe')
const preview = process.argv.includes('--preview')
const headed = preview || process.argv.includes('--headed')
const retryFixture = process.argv.includes('--fixture-ai-retry')
const missedClickFixture = process.argv.includes('--fixture-ai-missed-click')
const focusFixture = process.argv.includes('--fixture-ai-focus')
const hydrationFixture = process.argv.includes('--fixture-ai-hydration')
const filterFixture = hydrationFixture || focusFixture || missedClickFixture || process.argv.includes('--fixture-ai-filter')
const aiFixture = filterFixture || retryFixture || process.argv.includes('--fixture-ai')
const fixture = aiFixture || process.argv.includes('--fixture')
const resultsPath = filterFixture ? '/apartments/new-york-ny/under-2500/' : '/apartments/ny/'
const prefix = hydrationFixture ? 'fixture-ai-hydration-' : focusFixture ? 'fixture-ai-focus-' : missedClickFixture ? 'fixture-ai-missed-click-' : filterFixture ? 'fixture-ai-filter-' : retryFixture ? 'fixture-ai-retry-' : aiFixture ? 'fixture-ai-' : fixture ? 'fixture-' : ''
const profileRoot = resolve(root, '.tmp/background-probe-profile')
await mkdir(profileRoot, { recursive: true })
// Chrome can cache an unpacked worker across launches; each check must load this build.
const profile = await mkdtemp(resolve(profileRoot, 'run-'))
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: !headed, viewport: { width: 1440, height: 1000 },
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
})
let exitCode = 0
let fixtureServer
let workContext
try {
  let fixtureOrigin
  if (fixture) {
    // Explicit local fixture: validates actual extension keyboard/mouse commands in Chrome.
    // It does not fetch or bypass the target site's access controls or prove site compatibility.
    fixtureServer = createServer((request, response) => {
      const path = new URL(request.url, 'http://127.0.0.1').pathname
      const results = path === resultsPath
      const detail = path.startsWith('/fixture-apartment/')
      const cards = Array.from({ length: 7 }, (_, index) => `<article class="placard" data-listingid="aaaaaa${index}" style="min-height:700px"><a class="property-link" href="/fixture-apartment/aaaaaa${index}/"><span class="property-title">NYC fixture apartment ${index + 1}</span></a><p class="property-address">${index === 5 ? 'Mount Vernon' : 'New York'}, NY 10001</p><p class="${filterFixture && index !== 6 ? 'unknown-price-layout' : 'property-pricing'}">$${index === 6 ? '2,700' : '2,400'}</p><p>Local test property; not a real listing.</p></article>`).join('')
      const body = detail
        ? `<h1>Local listing detail: ${path}</h1><p>New York, NY 10001 — $2,400/month</p><p>Detail screenshot fixture, not a real property.</p><button id="contact">Contact property</button><a href="#amenities">Amenities</a><input aria-label="Move-in date"><button hidden>Hidden control</button><div hidden>HIDDEN_TEXT_SHOULD_NOT_APPEAR</div><script>window.fixtureMarker='SCRIPT_TEXT_SHOULD_NOT_APPEAR'</script>`
        : results
        ? `<h1>${filterFixture ? 'Apartments for Rent under $2,500 in New York NY' : 'Apartments for Rent in New York'}</h1><div style="height:600px;overflow-y:auto">${cards}</div>`
        : aiFixture
          ? `<h1>Discover Your New Home</h1><input id="quickSearchLookup" hidden><form action="${resultsPath}" onsubmit="this.elements.q.value=this.querySelector('.smart-search-input').textContent"><input type="hidden" name="q"><div class="smart-search-input" contenteditable="plaintext-only" ${retryFixture ? 'onkeydown="event.preventDefault()"' : ''} style="width:600px;min-height:24px;border:1px solid"></div><button type="button" onclick="if(this.form.querySelector('.smart-search-input').textContent!=='Apartments in New York City with rent under $2,500 per month'){document.title='Invalid query before Ai';return}this.form.requestSubmit()">✧ Ai</button></form>`
          : `<h1>Local action fixture</h1><form action="${resultsPath}"><input id="quickSearchLookup" name="q" placeholder="Search by Location"><button type="submit">Ai</button></form>`
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      const guardedBody = focusFixture && !results && !detail ? body.replace('onclick="if(', `onclick="if(!event.isTrusted || !document.hasFocus() || window.modelQuery!==this.form.querySelector('.smart-search-input').textContent){this.form.querySelector('.smart-search-input').textContent='';document.title='Widget rejected untrusted/unfocused input';return}if(`) : body
      response.end('<!doctype html><title>Local test fixture</title>' + (missedClickFixture && !results && !detail ? `<script>document.addEventListener('click',event=>{if(event.isTrusted && event.target.closest('button')){event.preventDefault();event.stopImmediatePropagation()}},true)</script>` : '') + guardedBody + (focusFixture && !results && !detail ? `<script>window.modelQuery='';document.addEventListener('keydown',event=>{if(!document.hasFocus())event.preventDefault()},true);document.addEventListener('input',event=>{if(document.hasFocus() && event.isTrusted)window.modelQuery=event.target.textContent});</script>` : '') + (hydrationFixture && !results && !detail ? `<script>setTimeout(()=>{const old=document.querySelector('.smart-search-input');const fresh=old.cloneNode(false);old.replaceWith(fresh);},1600)</script>` : ''))
    })
    await new Promise(resolveListen => fixtureServer.listen(0, '127.0.0.1', resolveListen))
    fixtureOrigin = 'http://127.0.0.1:' + fixtureServer.address().port
  }
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 20000 })
  const extensionId = new URL(worker.url()).hostname
  worker.on('console', message => { if (message.text().includes('apartment.background_probe.')) console.log(message.text()) })
  const control = await context.newPage()
  await control.goto(`chrome-extension://${extensionId}/background-probe.html${fixtureOrigin ? '?fixture=' + encodeURIComponent(fixtureOrigin) : ''}`)
  if (focusFixture) {
    workContext = await chromium.launchPersistentContext(await mkdtemp(resolve(profileRoot, 'work-')), { channel: 'chromium', headless: !headed, viewport: { width: 1440, height: 1000 } })
  }
  const work = await (workContext ?? context).newPage()
  await work.goto('data:text/html,<title>Your work</title><h1>Your work stays in this tab</h1><textarea id="typing" autofocus style="width:90vw;height:50vh;font-size:20px"></textarea>')
  const activeTab = () => worker.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id)
  const before = await activeTab()
  await control.locator('#run').click()
  const deadline = Date.now() + 180000
  let typed = ''
  let activeTabChanged = false
  while (Date.now() < deadline) {
    await work.locator('#typing').pressSequentially('work ', { delay: 20 })
    typed += 'work '
    if (await activeTab() !== before) activeTabChanged = true
    if (await control.locator('#run').isEnabled()) break
    await work.waitForTimeout(300)
  }
  const reportLink = control.locator('#diagnostics')
  if (!await reportLink.isVisible()) throw new Error('Test did not finish: ' + await control.locator('#status').textContent())
  const result = await reportLink.evaluate(async link => (await fetch(link.href)).json())
  if (await control.locator('#feedback-output, #result').count()) throw new Error('Large raw output must not be inserted into the page')
  const downloadableReport = await control.locator('#diagnostics').evaluate(async link => (await fetch(link.href)).json())
  if (downloadableReport.ok !== result.ok || downloadableReport.inputTracking?.checkpoints.length !== result.inputTracking?.checkpoints.length) throw new Error('Downloadable diagnostic report is incomplete')
  await mkdir(output, { recursive: true })
  await writeFile(resolve(output, prefix + 'result.json'), JSON.stringify(result, null, 2))
  if (!result.ok) {
    const failureImage = await control.locator('#screenshot').getAttribute('src')
    if (failureImage?.startsWith('data:image/png;base64,')) await writeFile(resolve(output, prefix + 'failure.png'), Buffer.from(failureImage.split(',')[1], 'base64'))
    throw new Error(`${result.stage}: ${result.error}. Diagnostic report: ${resolve(output, prefix + 'result.json')}`)
  }
  const expectedPhases = ['homepage-ready', 'query-entered', 'results-ready', 'results-bottom']
  if (JSON.stringify(result.pageCaptures?.map(capture => capture.phase)) !== JSON.stringify(expectedPhases)) throw new Error('Missing pre-action page captures')
  const pageCaptureFiles = []
  for (const [index, capture] of result.pageCaptures.entries()) {
    await control.locator('#page-capture-select').selectOption(String(index))
    const map = await control.locator('#page-capture-map').evaluate(async link => { link.click(); return (await fetch(link.href)).json() })
    const png = await control.locator('#page-capture-screenshot').getAttribute('href')
    const pngFile = await control.locator('#page-capture-screenshot').getAttribute('download')
    const mapFile = await control.locator('#page-capture-map').getAttribute('download')
    if (map.data.captureId !== capture.elements.captureId || map.screenshotFile !== pngFile || !map.documentStable || map.phase !== capture.phase || map.pageUrl !== map.data.url) throw new Error('Page screenshot/map metadata does not match')
    if (map.data.domSnapshot || map.data.accessibilityTree || typeof map.data.content !== 'string') throw new Error('Page element map must be compact')
    if (capture.phase === 'homepage-ready' && new URL(map.pageUrl).pathname !== '/') throw new Error('Homepage was not captured before navigation')
    if (capture.phase === 'homepage-ready' && map.data.content.includes(result.search.query)) throw new Error('Homepage capture happened after typing')
    if (aiFixture && capture.phase === 'query-entered' && !map.data.content.includes(result.search.query)) throw new Error('Missing query in the pre-submit capture')
    if (capture.phase === 'results-ready' && new URL(map.pageUrl).pathname !== new URL(result.search.url).pathname) throw new Error('Results were not captured after loading')
    if (!png?.startsWith('data:image/png;base64,')) throw new Error('Missing page checkpoint PNG')
    await writeFile(resolve(output, prefix + pngFile), Buffer.from(png.split(',')[1], 'base64'))
    await writeFile(resolve(output, prefix + mapFile), JSON.stringify(map, null, 2))
    pageCaptureFiles.push(prefix + pngFile, prefix + mapFile)
  }
  const image = await control.locator('#screenshot').getAttribute('src')
  if (!image?.startsWith('data:image/png;base64,')) throw new Error('Extension did not return a PNG screenshot')
  const typingPreserved = await work.locator('#typing').inputValue() === typed
  const report = { source: fixture ? `local ${hydrationFixture ? 'AI hub replacing its input during typing' : focusFixture ? 'AI hub requiring trusted focused input with a separate work window' : missedClickFixture ? 'AI hub suppressing native click delivery' : filterFixture ? 'AI hub with unreadable card prices and verified filters' : retryFixture ? 'AI hub with intercepted keys' : aiFixture ? 'AI hub' : 'classic input with Ai button'} fixture; not live Apartments.com` : 'live Apartments.com', browser: context.browser()?.version(), ...result, activeTabBefore: before, activeTabAfter: await activeTab(),
    activeTabChanged, typingPreserved, pageCaptureFiles, screenshotSource: 'extension chrome.debugger Page.captureScreenshot' }
  await mkdir(output, { recursive: true })
  await writeFile(resolve(output, prefix + 'result.json'), JSON.stringify(report, null, 2))
  if (result.listings?.some(listing => listing.status === 'failed')) console.error(JSON.stringify({ listingFailures: result.listings.filter(listing => listing.status === 'failed').map(listing => ({ url: listing.url, error: listing.error })) }))
  await writeFile(resolve(output, prefix + 'apartments-bottom.png'), Buffer.from(image.split(',')[1], 'base64'))
  const detailImages = await control.locator('[data-listing-screenshot]').evaluateAll(images => images.map(image => image.src))
  for (const [index, detailImage] of detailImages.entries()) {
    await writeFile(resolve(output, prefix + `listing-${index + 1}.png`), Buffer.from(detailImage.split(',')[1], 'base64'))
  }
  const artifacts = await control.locator('[data-listing-artifact]').evaluateAll(async links => Promise.all(links.map(async link => ({ kind: link.dataset.listingArtifact, index: Number(link.dataset.listingIndex), payload: await (await fetch(link.href)).json() }))))
  const artifactFiles = []
  for (const artifact of artifacts) {
    const listing = result.listings?.[artifact.index - 1]
    if (!listing || artifact.payload.listingUrl !== listing.finalUrl || !artifact.payload.documentStable || !artifact.payload.capturedAt) throw new Error('Artifact metadata does not match the captured listing')
    const data = artifact.payload.data
    if (artifact.kind === 'elements' && (!data.content || !/\[\d+\]/.test(data.content))) throw new Error('Screenshot element map has no indexed controls')
    if (artifact.kind === 'dom' && (!data.documents?.length || !Array.isArray(data.strings))) throw new Error('DOM artifact is empty')
    if (artifact.kind === 'accessibility' && !data.nodes?.length) throw new Error('Accessibility artifact is empty')
    if (artifact.kind === 'text' && (typeof data !== 'string' || !data.trim())) throw new Error('Page text artifact is empty')
    if (fixture) {
      const propertyId = new URL(listing.url).pathname.split('/').filter(Boolean).at(-1)
      const containsProperty = artifact.kind === 'elements' ? data.content.includes('Contact property') && !data.content.includes('Hidden control') : artifact.kind === 'dom' ? data.strings.some(value => value.includes(propertyId)) : artifact.kind === 'text' ? data.includes(propertyId) : data.nodes.some(node => node.name?.value?.includes(propertyId))
      if (!containsProperty) throw new Error('Artifact content does not identify its fixture property')
      if (artifact.kind === 'text' && /HIDDEN_TEXT_SHOULD_NOT_APPEAR|SCRIPT_TEXT_SHOULD_NOT_APPEAR/.test(data)) throw new Error('Readable text incorrectly included hidden or script content')
    }
    const file = prefix + `listing-${artifact.index}.${artifact.kind}.json`
    await writeFile(resolve(output, file), JSON.stringify(artifact.payload, null, 2))
    artifactFiles.push(file)
  }
  if (fixture && artifacts.length !== 20) throw new Error('Expected element map, DOM, accessibility and text artifacts for each of five listings')
  const plainTexts = await control.locator('[data-listing-text]').evaluateAll(async links => Promise.all(links.map(async link => ({ index: Number(link.dataset.listingText), text: await (await fetch(link.href)).text() }))))
  for (const plain of plainTexts) {
    if (plain.text !== artifacts.find(artifact => artifact.index === plain.index && artifact.kind === 'text')?.payload.data) throw new Error('Plain text download does not match the captured text')
    await writeFile(resolve(output, prefix + `listing-${plain.index}.txt`), plain.text)
  }
  if (fixture && plainTexts.length !== 5) throw new Error('Expected five plain text downloads')
  if (hydrationFixture && !result.inputTracking?.pageEvents.some(event => event.kind === 'field-replaced')) throw new Error('Expected the widget replacement to be tracked')
  for (const [index] of (result.listings ?? []).entries()) {
    const dom = artifacts.find(artifact => artifact.index === index + 1 && artifact.kind === 'dom')?.payload.data
    const ax = artifacts.find(artifact => artifact.index === index + 1 && artifact.kind === 'accessibility')?.payload.data
    if (!dom || !ax) continue
    const backendIds = new Set(dom.documents.flatMap(document => document.nodes?.backendNodeId ?? []))
    if (!ax.nodes.some(node => backendIds.has(node.backendDOMNodeId))) throw new Error('DOM and accessibility artifacts have no shared browser node identities')
  }
  for (const listing of result.listings ?? []) {
    const page = context.pages().find(page => page.url() === listing.finalUrl)
    if (page && await page.locator('#playwright-highlight-container').count()) throw new Error('Annotation overlay was left on the listing')
  }
  report.artifactFiles = artifactFiles
  if (process.argv.includes('--feedback')) {
    for (const [index, listing] of result.listings.slice(0, 2).entries()) {
      await control.locator('#feedback-target').selectOption(String(listing.tabId))
      const observation = await control.locator('#feedback-download').evaluate(async link => { link.click(); return (await fetch(link.href)).json() })
      const id = Number(observation.elements.content.match(/\[(\d+)\]<input/)[1])
      await control.locator('#feedback-input').fill(JSON.stringify({ action: 'type', element_id: id, value: `listing-${index + 1}-feedback` }))
      await control.locator('#feedback-send').click()
      await control.waitForFunction(() => !document.querySelector('#feedback-send').disabled, null, { polling: 100, timeout: 20000 })
      const feedbackStatus = await control.locator('#feedback-status').textContent()
      if (!feedbackStatus.includes('Action completed')) throw new Error(feedbackStatus)
      const current = await control.locator('#feedback-download').evaluate(async link => { link.click(); return (await fetch(link.href)).json() })
      const compact = await control.locator('#feedback-map-download').evaluate(async link => { link.click(); return (await fetch(link.href)).json() })
      const feedbackPng = await control.locator('#feedback-image-download').getAttribute('href')
      if (compact.data.captureId !== current.elements.captureId || compact.screenshotFile !== await control.locator('#feedback-image-download').getAttribute('download') || feedbackPng !== current.screenshot || compact.domSnapshot || compact.data.domSnapshot || compact.data.accessibilityTree) throw new Error('Feedback compact map and screenshot are not a matching pair')
      const page = context.pages().find(page => page.url() === listing.finalUrl)
      if (await page.locator('input').inputValue() !== `listing-${index + 1}-feedback`) throw new Error('Feedback did not reach the selected listing')
    }
    if (await context.pages().find(page => page.url() === result.listings[0].finalUrl).locator('input').inputValue() !== 'listing-1-feedback') throw new Error('Feedback crossed listing targets')
    if (await activeTab() !== before || await work.locator('#typing').inputValue() !== typed) throw new Error('Listing feedback interrupted background work')
    await control.locator('#feedback-stop').click()
    await control.waitForFunction(() => document.querySelector('#feedback-send').disabled && document.querySelector('#feedback-status').textContent.includes('stopped'), null, { polling: 100, timeout: 10000 })
    report.feedbackTargetsVerified = 2
  }
  await writeFile(resolve(output, prefix + 'result.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ verdict: report.verdict, captured: report.listings?.filter(listing => listing.status === 'captured').length, inputTracking: { checkpoints: report.inputTracking?.checkpoints.length, pageEvents: report.inputTracking?.pageEvents.length, browserEvents: report.inputTracking?.browserEvents.length }, activeTabChanged, typingPreserved, reportFile: resolve(output, prefix + 'result.json') }, null, 2))
  console.log(`Screenshot: ${resolve(output, prefix + 'apartments-bottom.png')}`)
  if (activeTabChanged || !typingPreserved || result.executionTabSelected) throw new Error('Background/typing checks failed')
  if (fixture && (result.listings?.filter(listing => listing.status === 'captured').length !== 5 || detailImages.length !== 5)) throw new Error('Expected five independently captured listing pages')
  if (result.verdict !== 'passed') console.log('INCONCLUSIVE: inspect screenshot; actual page scrolling was not proven.')
  if (preview) {
    console.log(`Test controls: chrome-extension://${extensionId}/background-probe.html`)
    console.log('Preview remains open. Use the test tab to run again while working elsewhere; close this browser when finished.')
    await new Promise(resolveClosed => context.once('close', resolveClosed))
  }
} catch (error) { console.error(error.message); exitCode = 1 }
finally { await context.close(); if (workContext) await workContext.close(); if (fixtureServer) await new Promise(resolveClose => fixtureServer.close(resolveClose)) }
process.exitCode = exitCode
