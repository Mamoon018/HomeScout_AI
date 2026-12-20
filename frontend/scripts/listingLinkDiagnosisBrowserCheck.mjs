/** Verify minimum URL checks and diagnose invalid/stale references with real browser DOM. */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/listing-link-diagnostics')
await mkdir(output, { recursive: true })
const tagger = (await build({ entryPoints: [resolve(root, 'frontend/scripts/screenshotTagger.ts')], bundle: true,
  write: false, format: 'iife', target: 'chrome116' })).outputFiles[0].text
const probe = (await build({ stdin: { contents: "import { probeListingLink } from './scripts/listingLinkDiagnostics'; globalThis.__listingLinkProbe = probeListingLink;",
  resolveDir: resolve(root, 'frontend'), loader: 'ts' }, bundle: true, write: false, format: 'iife', target: 'chrome116' })).outputFiles[0].text
const site = 'https://www.wg-gesucht.de/'
const href = site + 'wg-zimmer-in-Frankfurt-am-Main.14000001.html'
const browser = await chromium.launch({ channel: 'chromium', headless: true })
const cases = []
try {
  async function check(name, html, expected, mutate) {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } })
    try {
      const page = await context.newPage()
      await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body:
        `<!doctype html><meta charset="utf-8"><style>body{font:18px Arial}button,a,[role=button]{display:inline-block;margin:8px;padding:12px}</style>
        <nav>${Array.from({ length: 12 }, (_, i) => `<button>Navigation ${i}</button>`).join('')}</nav>${html}` }))
      await page.goto(site + 'diagnostic-fixture')
      await page.evaluate(tagger)
      const capture = await page.evaluate(() => globalThis.__homeScoutScreenshotTagger.tag())
      await page.evaluate(() => globalThis.__homeScoutScreenshotTagger.clean())
      const declaration = capture.content.split('\n').find(line => /id=selected(?:[ >]|$)/.test(line))
      assert(declaration, `Expected indexed target for ${name}`)
      const id = Number(declaration.match(/\[(\d+)\]/)[1])
      const input = { captureId: capture.captureId, url: capture.url, timeOrigin: capture.timeOrigin, ids: [id] }
      if (mutate) await mutate(page)
      const diagnosis = await page.evaluate(input => globalThis.__homeScoutScreenshotTagger.diagnoseListingLinks(input)[0], input)
      const resolution = await page.evaluate(input => {
        try { return { links: globalThis.__homeScoutScreenshotTagger.resolveListingLinks(input) } }
        catch (error) { return { error: error.message } }
      }, input)
      assert.equal(diagnosis.code, expected, JSON.stringify(diagnosis))
      if (expected === 'OK') assert.equal(resolution.links[0].href, diagnosis.captured.accepted_href)
      else assert.match(resolution.error, new RegExp(`STALE_LISTING_REFERENCE:${expected}:${id}`))
      if (expected === 'NESTED_LISTING_LINK' || expected === 'LISTING_URL_UNRECOGNIZED' || expected === 'LISTING_HREF_MISSING') {
        assert(capture.listing_link_diagnostics.some(item => item.element_id === id && item.code === expected), 'Capture must retain the original href evidence')
        assert.equal(capture.listing_links.some(link => link.element_id === id), false, 'Diagnostics must not add fallback queue targets')
      }
      cases.push({ name, selected_element_id: id, diagnosis, resolution })
    } finally { await context.close() }
  }

  await check('direct-supported-link', `<a id="selected" href="${href}">Room listing</a>`, 'OK')
  await check('equivalent-url-normalization', `<a id="selected" href="${href}">Room listing</a>`, 'OK',
    page => page.locator('#selected').evaluate(node => { node.href = '/wg-zimmer-in-Frankfurt-am-Main.14000001.html' }))
  await check('nested-link-in-card', `<div id="selected" role="button" tabindex="0"><a href="${href}">Room listing</a></div>`, 'NESTED_LISTING_LINK')
  await check('alternative-url-path', '<a id="selected" href="/angebot/14000001">Room listing</a>', 'OK')
  const queryHref = site + 'wg-zimmer-in-Frankfurt-am-Main.41.0.1.0.html?asset_id=14058975&pu=17977258'
  await check('query-based-image-link', `<a id="selected" href="${queryHref}"><img width="80" height="60" alt="Room photo"></a>`, 'OK')
  await check('query-based-title-link', `<a id="selected" href="${queryHref}"><h2>Room title</h2></a>`, 'OK')
  await check('off-site-image-link', '<a id="selected" href="https://unrelated.example/room"><img width="80" height="60" alt="Room photo"></a>', 'LISTING_URL_UNRECOGNIZED')
  await check('missing-href', '<a id="selected" role="link" tabindex="0">Room listing</a>', 'LISTING_HREF_MISSING')
  await check('changed-href', `<a id="selected" href="${href}">Room listing</a>`, 'LISTING_URL_CHANGED',
    page => page.locator('#selected').evaluate(node => { node.href = '/14000002.html' }))
  await check('replaced-element', `<a id="selected" href="${href}">Room listing</a>`, 'ELEMENT_REPLACED',
    page => page.locator('#selected').evaluate(node => node.replaceWith(node.cloneNode(true))))
  await check('changed-element', `<a id="selected" href="${href}">Room listing</a>`, 'ELEMENT_CHANGED',
    page => page.locator('#selected').evaluate(node => node.setAttribute('aria-label', 'Different listing')))
  await check('outside-viewport', `<a id="selected" href="${href}">Room listing</a>`, 'ELEMENT_OUTSIDE_VIEWPORT',
    page => page.locator('#selected').evaluate(node => { node.style.transform = 'translateY(1200px)' }))
  await check('hidden-element', `<a id="selected" href="${href}">Room listing</a>`, 'ELEMENT_HIDDEN',
    page => page.locator('#selected').evaluate(node => { node.style.visibility = 'hidden' }))

  let live = null
  if (process.argv.includes('--live')) {
    const historical = JSON.parse(await readFile(resolve(output, 'historical-capture.json'), 'utf8'))
    const context = await browser.newContext({ viewport: { width: 1536, height: 686 } })
    try {
      const page = await context.newPage()
      const response = await page.goto(historical.page_url, { waitUntil: 'domcontentloaded', timeout: 45000 })
      try { await page.locator('a[id^="liste-details-ad-"]').first().waitFor({ state: 'attached', timeout: 15000 }) } catch { /* Report a blocked/changed page rather than bypassing it. */ }
      await page.evaluate(probe)
      const cards = await page.locator('a[id^="liste-details-ad-"]').evaluateAll(nodes => nodes.slice(0, 60).map(node => ({
        dom_id: node.id, label: node.getAttribute('aria-label'), href: node.getAttribute('href'),
        rect: (() => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })(),
        display: getComputedStyle(node).display, visibility: getComputedStyle(node).visibility,
        probe: globalThis.__listingLinkProbe(node, location.origin + '/'),
      })))
      const matches = cards.filter(card => card.dom_id.startsWith('liste-details-ad-140') && card.label?.startsWith('Zimmer - Großes Möbl'))
      const visibleRejected = matches.find(card => card.rect.width > 0 && card.rect.height > 0 && card.probe.absolute_href?.includes('asset_id='))
      let replay = null
      if (visibleRejected) {
        await check('matching-live-card-url', `<a id="selected" href="${visibleRejected.probe.absolute_href.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">Room listing</a>`, 'OK')
        await page.evaluate(({ id, href }) => {
          const anchor = [...document.querySelectorAll('a[id]')].find(node => node.id === id && node.getAttribute('href') === href)
          anchor?.scrollIntoView({ block: 'center', behavior: 'instant' })
        }, { id: visibleRejected.dom_id, href: visibleRejected.href })
        await page.evaluate(tagger)
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const observation = await page.evaluate(() => globalThis.__homeScoutScreenshotTagger.tag())
            await page.evaluate(() => globalThis.__homeScoutScreenshotTagger.clean())
            const selected = observation.listing_links.find(item => item.href === visibleRejected.probe.absolute_href)
            if (selected) {
              const identity = { captureId: observation.captureId, url: observation.url, timeOrigin: observation.timeOrigin, ids: [selected.element_id] }
              replay = await page.evaluate(input => {
                const diagnosis = globalThis.__homeScoutScreenshotTagger.diagnoseListingLinks(input)[0]
                try { return { diagnosis, links: globalThis.__homeScoutScreenshotTagger.resolveListingLinks(input) } }
                catch (error) { return { diagnosis, error: error.message } }
              }, identity)
            } else replay = { limitation: 'The current annotated map does not expose the matching card; raw live DOM probe still available.' }
            break
          } catch (error) {
            await page.evaluate(() => globalThis.__homeScoutScreenshotTagger?.clean()).catch(() => {})
            replay = { error: error.message }
            if (!error.message.includes('CAPTURE_LAYOUT_UNSTABLE')) break
          }
        }
      }
      live = { status: response?.status(), url: page.url(), title: await page.title(), inspected_card_count: cards.length,
        original_card_candidates: matches, replay, cards, historical_dom_available: false,
        limitation: 'Fresh DOM evidence can identify a current matching card; it does not reconstruct the historical DOM or prove it did not change.' }
    } catch (error) { live = { error: error.message, historical_dom_available: false } }
    finally { await context.close() }
  }
  await writeFile(resolve(output, 'result.json'), JSON.stringify({ ok: true, cases, live, extractor_policy_changed: true }, null, 2))
  console.log(JSON.stringify({ ok: true, cases: cases.map(item => ({ name: item.name, id: item.selected_element_id, code: item.diagnosis.code })),
    live: live ? { ...live, cards: undefined } : null, extractor_policy_changed: true }))
} finally { await browser.close() }
