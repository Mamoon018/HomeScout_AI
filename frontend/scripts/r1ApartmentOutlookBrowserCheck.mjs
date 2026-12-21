/** Real /home rendering with intercepted APIs. No backend or live model is contacted.
 * Uses the same local Playwright installation as the existing browser checks.
 * Run: node scripts/r1ApartmentOutlookBrowserCheck.mjs
 */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from 'esbuild'
import { createServer } from 'vite'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/r1-apartment-outlook')
const review = resolve(root, '.impeccable/review')
await mkdir(output, { recursive: true })
await mkdir(review, { recursive: true })
const fixture = await build({
  entryPoints: [resolve(root, 'frontend/src/mocks/fixtures/r1Bodies.ts')],
  alias: { '@': resolve(root, 'frontend/src') }, bundle: true, write: false, format: 'esm',
})
const { BODY, RUN_ID } = await import(`data:text/javascript;base64,${Buffer.from(fixture.outputFiles[0].text).toString('base64')}`)
const finished = structuredClone(BODY.finished)
finished.user_requirements_structured.apartment_requirements = [
  'Furnished', 'Large double bed', 'Lamps', 'Bright lights', 'Room tables',
  'Separate side tables', 'Window',
].map((description, index) => ({ id: index + 1, description, source_quote: description.toLowerCase() }))

process.env.VITE_USE_MOCK_API = 'false'
const server = await createServer({ root: resolve(root, 'frontend'), server: { host: 'localhost', port: 5188, strictPort: true } })
await server.listen()
let browser
const results = []
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ ignoreHTTPSErrors: true, reducedMotion: 'reduce' })
  const page = await context.newPage()
  async function noHorizontalOverflow() {
    const overflow = await page.evaluate(() => {
      if (document.documentElement.scrollWidth <= innerWidth) return []
      return [...document.querySelectorAll('body *')]
        .filter((node) => node.getBoundingClientRect().right > innerWidth + 1)
        .slice(0, 8).map((node) => ({ tag: node.tagName, className: node.getAttribute('class'), right: node.getBoundingClientRect().right }))
    })
    assert.deepEqual(overflow, [], 'Horizontal overflow')
  }
  let response = finished
  const unexpected = []
  const errors = []
  const mutations = []
  const reads = []
  const nextRunId = "3f2b8c1e-0000-4000-8000-0000000000cc"
  page.on('pageerror', (error) => errors.push(error.message))
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/user_welcome') return route.fulfill({ json: { message: 'Welcome!' } })
    if (url.pathname === '/api/requirement-interpretation/runs' && route.request().method() === 'POST') {
      mutations.push('start')
      if (mutations.filter(value => value === 'start').length > 1) return route.fulfill({ status: 201, json: { ...finished, run_id: nextRunId } })
      const paused = structuredClone(BODY.paused)
      paused.user_requirements_structured = finished.user_requirements_structured
      return route.fulfill({ status: 201, json: paused })
    }
    if (url.pathname === `/api/requirement-interpretation/runs/${RUN_ID}/clarification-answers`) {
      mutations.push('answers')
      return route.fulfill({ json: finished })
    }
    if (url.pathname === `/api/requirement-interpretation/runs/${RUN_ID}`) {
      reads.push(url.pathname)
      return route.fulfill({ json: response })
    }
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) {
      unexpected.push(url.pathname)
      return route.abort()
    }
    // Keep this check offline apart from this local Vite server.
    if (url.hostname !== 'localhost') return route.abort()
    return route.continue()
  })
  const base = server.resolvedUrls.local[0]
  await page.setViewportSize({ width: 1440, height: 1100 })
  await page.goto(`${base}home?run=${RUN_ID}`)
  const card = page.getByRole('region', { name: 'Apartment Outlook', exact: true })
  await card.waitFor()
  await page.getByRole('button', { name: 'Show breakdown', exact: true }).waitFor()
  await page.evaluate(() => document.fonts.ready)
  const list = card.getByRole('list', { name: 'Apartment requirements' })
  assert.equal(await list.locator('li').count(), 6)
  const firstHeight = (await card.boundingBox()).height
  assert.ok(firstHeight < 350, `Desktop card grew to ${firstHeight}px`)
  assert.ok((await list.boundingBox()).width <= (await card.boundingBox()).width / 3)
  const firstRadio = card.getByRole('radio', { name: 'Apartments.com', exact: true })
  const secondRadio = card.getByRole('radio', { name: 'WG-Gesucht', exact: true })
  assert.equal(await firstRadio.isChecked(), false)
  await card.getByText('Your choice', {exact:true}).waitFor()
  await card.getByText('No website selected', {exact:true}).waitFor()
  assert.equal(await card.locator('.apartment-outlook-website-hint').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(246, 237, 219)')
  await card.screenshot({path: resolve(output, 'website-warm-instruction.png')})
  const optionSurface = await card.locator('.apartment-outlook-site').first().evaluate(node => ({background: getComputedStyle(node).backgroundColor, border: getComputedStyle(node).borderColor}))
  await firstRadio.check()
  assert.deepEqual(await card.locator('.apartment-outlook-site').first().evaluate(node => ({background: getComputedStyle(node).backgroundColor, border: getComputedStyle(node).borderColor})), optionSurface)
  assert.equal(await card.locator('.apartment-outlook-choice-badge').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(227, 237, 219)')
  assert.equal(await card.locator('.apartment-outlook-website-hint').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(227, 237, 219)')
  await card.getByText('Apartments.com selected', {exact:true}).waitFor()
  await secondRadio.check()
  assert.equal(await firstRadio.isChecked(), false)
  assert.equal(await secondRadio.isChecked(), true)
  assert.deepEqual(await card.locator('.apartment-outlook-site').last().evaluate(node => ({background: getComputedStyle(node).backgroundColor, border: getComputedStyle(node).borderColor})), optionSurface)
  await card.getByText('WG-Gesucht selected', {exact:true}).waitFor()
  await card.getByText('Selected', {exact:true}).waitFor()
  // Inspect the native link target, cancel its navigation and prove selection is independent.
  const link = card.getByRole('link', { name: 'Visit Apartments.com (opens in a new tab)' })
  assert.equal(await link.getAttribute('href'), 'https://www.apartments.com/')
  await link.evaluate((node) => node.addEventListener('click', (event) => event.preventDefault(), { once: true }))
  await link.click()
  assert.equal(await secondRadio.isChecked(), true)
  await card.getByRole('button', { name: 'Next apartment requirements' }).click()
  assert.equal(await list.getAttribute('start'), '7')
  assert.ok(await list.getByText('Window', { exact: true }).isVisible())
  assert.equal((await card.boundingBox()).height, firstHeight)
  await card.getByRole('button', { name: 'Previous apartment requirements' }).click()
  for (const img of await card.locator('img').all()) assert.ok(await img.evaluate((node) => node.complete && node.naturalWidth > 0))
  await page.screenshot({ path: resolve(review, 'desktop.png'), fullPage: true })
  await card.screenshot({ path: resolve(output, 'desktop-card.png') })
  await card.screenshot({path: resolve(output, 'website-warm-selected.png')})
  results.push({ check: 'desktop, branding, pagination, links, exclusive source, collapse', passed: true, height: firstHeight })

  // Keyboard operation and long content retain access without widening or growing the card.
  await firstRadio.focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowRight')
  assert.ok(await secondRadio.isChecked())
  response = structuredClone(finished)
  response.user_requirements_structured.apartment_requirements[0].description = 'A separate furnished room with '.repeat(60)
  await page.reload()
  await card.waitFor()
  assert.ok(await list.evaluate((node) => node.scrollHeight > node.clientHeight))
  await list.focus()
  await page.keyboard.press('End')
  await page.waitForFunction(() => document.activeElement?.scrollTop > 0)
  await page.setViewportSize({ width: 768, height: 1024 })
  await noHorizontalOverflow()
  await page.getByRole('button', { name: 'Show breakdown', exact: true }).waitFor()
  await page.screenshot({ path: resolve(review, 'user-768.png'), fullPage: true })
  results.push({ check: 'long text scrolling, keyboard, tablet width', passed: true })

  response = finished
  await page.reload()
  await card.waitFor()
  await page.getByRole('button', { name: 'Show breakdown', exact: true }).waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await list.isVisible())
  const resultsList = card.getByRole('list', { name: 'Planned apartment results' })
  assert.ok(await resultsList.isVisible())
  assert.equal(await resultsList.locator('li').count(), 5)
  const mobileHeight = (await card.boundingBox()).height
  await noHorizontalOverflow()
  await page.screenshot({ path: resolve(review, 'mobile.png'), fullPage: true })
  await card.screenshot({ path: resolve(output, 'mobile-card.png') })
  await page.setViewportSize({ width: 320, height: 740 })
  await noHorizontalOverflow()
  await page.screenshot({ path: resolve(review, 'user-320.png'), fullPage: true })
  results.push({ check: 'mobile 390/320, stacked sections, all outputs accessible, no overflow', passed: true, height: mobileHeight })

  response = structuredClone(BODY.finished)
  delete response.user_requirements_structured.apartment_requirements
  await page.reload()
  await card.getByText('No apartment requirements stated in this brief.', { exact: true }).waitFor()
  assert.equal(await firstRadio.isChecked(), false)
  assert.equal(await secondRadio.isChecked(), false)
  response = { run_id: RUN_ID, status: 'failed', retryable: true }
  await page.reload()
  await page.getByRole('button', { name: 'Retry', exact: true }).waitFor()
  assert.equal(await card.count(), 0)
  response = finished
  await page.evaluate(() => sessionStorage.clear())
  await page.goto(`${base}home`)
  await page.setViewportSize({ width: 1280, height: 900 })
  const menu = page.getByRole('navigation', { name: 'Main', exact: true })
  async function checkMenu() {
    // Measure one frame so automatic page scrolling cannot skew separate reads.
    const tops = await menu.getByRole('link').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top))
    // Hover lifts an individual link by 1px without changing its layout row.
    assert.ok(Math.max(...tops) - Math.min(...tops) < 3, 'Menu links must stay on one row')
    assert.ok(await menu.locator('ul').evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'Desktop menu must fit without scrolling')
    return (await menu.boundingBox()).height
  }
  await page.getByRole('textbox').waitFor()
  const initialMenuHeight = await checkMenu()
  await page.getByRole('textbox').fill('A furnished apartment near public transport. '.repeat(180))
  const textarea = page.getByRole('textbox')
  assert.ok(await textarea.evaluate(node => node.scrollHeight > node.clientHeight))
  const scrollbar = await textarea.evaluate(node => ({
    color: getComputedStyle(node).scrollbarColor,
    scheme: getComputedStyle(node).colorScheme,
    thumb: getComputedStyle(node, '::-webkit-scrollbar-thumb').backgroundColor,
    track: getComputedStyle(node, '::-webkit-scrollbar-track').backgroundColor,
  }))
  assert.ok(scrollbar.color.includes('158, 171, 134'), 'Scrollbar thumb uses the sage palette')
  assert.equal(scrollbar.scheme, 'light')
  assert.notEqual(scrollbar.track, 'rgb(0, 0, 0)')
  await textarea.evaluate(node => { node.scrollTop = node.scrollHeight / 2 })
  await page.screenshot({path: resolve(output, 'composer-scrollbar.png'), fullPage: true})
  await menu.screenshot({path: resolve(output, 'menu-before-results.png')})
  await page.getByRole('textbox').fill('I want a furnished apartment with a large double bed, lamps, bright lights, room tables, separate side tables and a window. I also need a park nearby. '.repeat(5))
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.getByRole('form', { name: 'Clarification questions' }).waitFor()
  assert.equal(await card.count(), 0)
  assert.equal(await checkMenu(), initialMenuHeight)
  await page.setViewportSize({ width: 1440, height: 1100 })
  const persona = page.getByRole('region', { name: 'User Persona', exact: true })
  const askedFor = page.getByRole('region', { name: 'What you asked for', exact: true })
  assert.equal((await persona.boundingBox()).height, (await askedFor.boundingBox()).height)
  const unsure = page.getByRole('region', { name: 'Not sure yet', exact: true })
  const question = page.getByRole('region', { name: 'A question for you', exact: true })
  assert.equal((await unsure.boundingBox()).y, (await question.boundingBox()).y)
  assert.ok(Math.abs((await unsure.boundingBox()).height - (await question.boundingBox()).height) < 2)
  assert.ok(await askedFor.locator('.place-grid').evaluate(node => node.scrollHeight > node.clientHeight))
  await page.screenshot({ path: resolve(output, 'design-a-clarifying.png'), fullPage: true })
  await page.getByText('a private balcony or loggia', { exact: true }).click()
  await page.getByRole('button', { name: 'Submit', exact: true }).click()
  await page.getByRole('button', { name: 'Show breakdown', exact: true }).waitFor()
  assert.ok(await card.isVisible())
  assert.equal(await unsure.count(), 0)
  await page.getByRole('button', { name: 'Show breakdown', exact: true }).click()
  await page.screenshot({ path: resolve(output, 'design-a-complete.png'), fullPage: true })
  await page.setViewportSize({ width: 1280, height: 900 })
  assert.equal(await checkMenu(), initialMenuHeight)
  await menu.screenshot({path: resolve(output, 'menu-after-results.png')})
  await page.setViewportSize({ width: 1440, height: 1100 })
  const columns = await card.locator('.apartment-outlook-body > *').all()
  const boxes = await Promise.all(columns.map((column) => column.boundingBox()))
  assert.equal(boxes.length, 3)
  assert.equal(boxes[0].y, boxes[1].y)
  assert.equal(boxes[1].y, boxes[2].y)
  assert.ok(boxes[0].x < boxes[1].x && boxes[1].x < boxes[2].x)
  assert.deepEqual(mutations, ['start', 'answers'])
  assert.deepEqual(errors, [])
  assert.deepEqual(unexpected, [])
  results.push({ check: 'legacy response, reload reset, early failure, no page errors/unmocked API calls', passed: true })
  results.push({ check: 'composer submit, clarification answers, finished plan and persistent card', passed: true })
  results.push({check: 'sage composer scrollbar and single-row menu before/during/after results at 1280px', passed: true})
  await page.evaluate(() => {
    sessionStorage.setItem('homescout.r2.run', JSON.stringify({ runId: 'old-r2' }))
    sessionStorage.setItem('homescout.r3.run', JSON.stringify({ runId: 'old-r3' }))
    sessionStorage.setItem('reset-check-unrelated', 'preserve')
  })
  const readsBeforeReset = reads.length
  const mutationsBeforeReset = mutations.length
  const reset = page.getByRole('link', { name: 'Start Over', exact: true })
  const nextStep = page.getByRole('link', { name: "Let's get Proximity Analysis", exact: true })
  assert.ok((await reset.boundingBox()).x < (await nextStep.boundingBox()).x)
  await reset.click()
  await page.waitForURL(url => url.pathname === '/home' && !url.searchParams.has('run'))
  await page.getByRole('heading', { name: 'Start your Homescout' }).waitFor()
  assert.equal(await textarea.inputValue(), '')
  assert.equal(await page.getByRole('button', { name: 'Send', exact: true }).isEnabled(), false)
  assert.equal(await card.count(), 0)
  assert.ok(await textarea.evaluate(node => node === document.activeElement))
  const remaining = await page.evaluate(() => ['homescout.r1.runId', 'homescout.r2.run', 'homescout.r3.run'].map(key => sessionStorage.getItem(key)))
  assert.deepEqual(remaining, [null, null, null])
  assert.equal(await page.evaluate(() => sessionStorage.getItem('reset-check-unrelated')), 'preserve')
  assert.equal(mutations.length, mutationsBeforeReset)
  await page.reload()
  await page.getByRole('heading', { name: 'Start your Homescout' }).waitFor()
  assert.equal(await textarea.inputValue(), '')
  assert.equal(new URL(page.url()).searchParams.has('run'), false)
  assert.equal(reads.length, readsBeforeReset)
  assert.equal(mutations.length, mutationsBeforeReset)
  await page.screenshot({path: resolve(output, 'start-over-empty-composer.png'), fullPage: true})
  await textarea.fill('A new apartment brief with a fitted kitchen and a sunny bedroom near a park. '.repeat(9))
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.waitForURL(url => url.searchParams.get('run') === nextRunId)
  await card.waitFor()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('homescout.r1.runId')), nextRunId)
  assert.deepEqual(mutations, ['start', 'answers', 'start'])
  assert.deepEqual(errors, [])
  assert.deepEqual(unexpected, [])
  results.push({check: 'Start Over clears workflow, URL, results and composer; reload stays empty; new search gets a new ID without automatic calls', passed: true})
  results.push({check: 'warm website instruction, choice badge, exclusive selection feedback and reset', passed: true})
  await writeFile(resolve(output, 'results.json'), JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
