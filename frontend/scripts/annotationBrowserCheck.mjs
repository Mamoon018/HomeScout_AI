/** Actual capture helper in Playwright; local filter reproduction, no live sites or LLMs. */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from 'esbuild'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/annotation-check')
await mkdir(output, { recursive: true })
const bundle = await build({ entryPoints: [resolve(root, 'frontend/scripts/screenshotTagger.ts')], bundle: true, write: false, format: 'iife', target: 'chrome116' })
const html = await readFile(resolve(import.meta.dirname, 'fixtures/annotation-filter.html'), 'utf8')
const browser = await chromium.launch({ channel: 'chromium', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1030, height: 1060 }, deviceScaleFactor: 1 })
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: html }))
  await page.goto('https://localhost/annotation-check')
  await page.evaluate(() => {
    for (const input of document.querySelectorAll('input[type=checkbox]')) {
      input.addEventListener('change', () => { for (const label of input.labels) label.setAttribute('aria-checked', String(input.checked)) })
    }
  })
  await page.evaluate(bundle.outputFiles[0].text)
  const control = page.locator('#balcony')
  const tile = page.locator('#balcony-tile')
  const original = await tile.evaluate(node => ({ border: getComputedStyle(node).borderTopColor, background: getComputedStyle(node).backgroundColor }))
  assert.equal(original.border, 'rgb(255, 140, 0)')

  async function capture(name, selected) {
    const observation = await page.evaluate(async () => globalThis.__homeScoutScreenshotTagger.tag())
    const indexedIds = await page.evaluate(() => [...document.querySelectorAll('#playwright-highlight-container .playwright-highlight-label')].map(node => Number(node.textContent)))
    assert.deepEqual([...observation.element_ids].sort((a, b) => a - b), indexedIds.sort((a, b) => a - b), 'Element inventory must match the badges in this capture')
    assert.equal(await control.isChecked(), selected, 'Annotation must not toggle the control')
    const styles = await page.evaluate(() => [...document.getElementById('playwright-highlight-container').children].map(node => {
      const style = getComputedStyle(node)
      return { label: node.classList.contains('playwright-highlight-label'), background: style.backgroundColor, color: style.color,
        border: style.borderTopWidth, outline: style.outlineStyle, offset: style.outlineOffset }
    }))
    const labels = styles.filter(style => style.label), outlines = styles.filter(style => !style.label)
    assert(labels.length > 0 && outlines.length > 0, 'Captured targets must keep ID labels and outlines')
    assert(labels.every(style => style.background === 'rgb(38, 50, 56)' && style.color === 'rgb(255, 255, 255)'), 'Badges must be neutral and opaque')
    assert(outlines.every(style => style.background === 'rgba(0, 0, 0, 0)' && style.border === '0px' && style.outline === 'dashed' && style.offset === '2px'), 'Outlines must not paint over the page fill or selected border')
    const screenshot = await page.screenshot({ path: resolve(output, `${name}.png`), fullPage: true })
    const rect = await tile.boundingBox()
    const pixels = await page.evaluate(async ({ image, x, y, width }) => {
      const screenshot = new Image()
      screenshot.src = image
      await screenshot.decode()
      const canvas = document.createElement('canvas')
      canvas.width = screenshot.naturalWidth; canvas.height = screenshot.naturalHeight
      const ctx = canvas.getContext('2d')
      ctx.drawImage(screenshot, 0, 0)
      return { border: [...ctx.getImageData(Math.floor(x + width / 2), Math.floor(y), 1, 1).data],
        fill: [...ctx.getImageData(Math.floor(x + 18), Math.floor(y + 18), 1, 1).data] }
    }, { image: `data:image/png;base64,${screenshot.toString('base64')}`, ...rect })
    assert.deepEqual(pixels.fill, [255, 255, 255, 255], 'Annotations must leave the white tile untinted')
    assert.deepEqual(pixels.border, selected ? [255, 140, 0, 255] : [204, 204, 204, 255], 'Captured pixels must show the actual orange/gray selection border')
    await page.evaluate(async () => globalThis.__homeScoutScreenshotTagger.clean())
    assert.equal(await page.locator('#playwright-highlight-container').count(), 0)
    return { observation, labels: labels.length, outlines: outlines.length, pixels }
  }

  const selected = await capture('selected', true)
  const line = selected.observation.content.split('\n').find(line => /id=balcony-tile(?:[ >]|$)/.test(line))
  assert(line, 'Selected tile must retain its actionable PageController ID')
  const element_id = Number(line.match(/\[(\d+)\]/)[1])
  const target = await page.evaluate(async input => globalThis.__homeScoutScreenshotTagger.applyCapturedAction(input), {
    captureId: selected.observation.captureId, url: selected.observation.url, timeOrigin: selected.observation.timeOrigin,
    action: { action: 'click', element_id },
  })
  assert.equal(target.success, true)
  await page.mouse.click(target.x, target.y)
  const unselected = await capture('unselected', false)
  const result = { ok: true, selectedBorderPreserved: true, unselectedBorderPreserved: true, noColoredFill: true,
    neutralBadges: true, actionableIdsPreserved: true, cleanupVerified: true, labels: selected.labels,
    selectedPixels: selected.pixels, unselectedPixels: unselected.pixels, liveLlmCalls: false }
  await writeFile(resolve(output, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally { await browser.close() }
