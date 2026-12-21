/** Live read/search-only diagnosis in a fresh browser profile, real extension executor. */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from 'esbuild'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const root = resolve(import.meta.dirname, '../..'), output = resolve(root, '.playwright-mcp/filter-followup')
await mkdir(output, { recursive: true })
const run = await mkdtemp(resolve(output, 'live-')), extension = resolve(run, 'extension')
await cp(resolve(root, 'browser-extension/dist'), extension, { recursive: true })
const tagger = (await build({ entryPoints: [resolve(root, 'frontend/scripts/screenshotTagger.ts')], bundle: true, write: false, format: 'iife' })).outputFiles[0].text
await build({ stdin: { contents: `
import {annotatedScreenshot} from './browser-extension/src/annotatedScreenshot';
import {createUIActionExecution} from './browser-extension/src/uiActionExecution';
import {createExecutionStore} from './browser-extension/src/executionStore';
const store=createExecutionStore(indexedDB,'live-filter-diagnosis');const task_id=crypto.randomUUID();
const executor=createUIActionExecution(chrome,store,async()=>true);
export async function capture(tabId){await chrome.debugger.attach({tabId},'1.3');try{
await chrome.debugger.sendCommand({tabId},'Emulation.setFocusEmulationEnabled',{enabled:true});
const ss_id=crypto.randomUUID(),c=await annotatedScreenshot(chrome,tabId,{task_id,ss_id});
await store.acceptInput({task_id,key:task_id,origin:'https://localhost:5173',frontend_tab_id:tabId,input:{version:1,requirements:'Diagnostic',target_sites:['https://www.wg-gesucht.de/']}});
await store.saveCapture({task_id,ss_id,status:'completed',target_site:'https://www.wg-gesucht.de/',tab_id:tabId,compact_element_map_file:'diagnostic.json',capture_identity:{captureId:c.elements.captureId,url:c.elements.url,timeOrigin:c.elements.timeOrigin,executionContextId:c.executionContextId}});
return {task_id,ss_id,...c};}finally{await chrome.debugger.detach({tabId})}}
export async function execute(a){return {status:await executor.execute(a),receipt:await store.getDelivery(a.task_id,a.ss_id)}}
`, resolveDir: root }, bundle: true, format: 'esm', outfile: resolve(extension, 'diagnosis.js'), define: { __PROBE_TAGGER__: JSON.stringify(tagger) } })
const workerPath = resolve(extension, 'serviceWorker.js')
await writeFile(workerPath, "import * as diagnosis from './diagnosis.js';globalThis.diagnosis=diagnosis;\n" + await readFile(workerPath, 'utf8'))
const context = await chromium.launchPersistentContext(resolve(run, 'profile'), { channel: 'chromium', headless: true, viewport: { width: 1440, height: 1000 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] })
const results = [], events = []
try {
  await context.tracing.start({ screenshots: true, snapshots: true, sources: true })
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  worker.on('console', m => { try { events.push(JSON.parse(m.text())) } catch {} })
  const page = await context.newPage()
  page.on('console', m => { try { events.push(JSON.parse(m.text())) } catch {} })
  await page.goto('https://www.wg-gesucht.de/wohnungen-in-Muenchen.90.2.1.0.html', { waitUntil: 'domcontentloaded' })
  await page.locator('#cmpwelcomebtnsave').click({ timeout: 10000 }).catch(() => {})
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({})).at(-1).id)
  const action = async (label, selector, name, fields = {}) => {
    const c = await worker.evaluate(tab => diagnosis.capture(tab), tabId)
    await writeFile(resolve(output, label+'.map.json'), JSON.stringify(c.elements, null, 2))
    await writeFile(resolve(output, label+'.png'), Buffer.from(c.screenshot.split(',')[1], 'base64'))
    const matches = c.elements.content.split('\n').filter(line => line.includes(selector))
    if (label === 'size-apply') assert(c.elements.controls.some(control => control.name === 'min_size' && control.value === '50'), 'Map must report the live edited value')
    if (matches.length !== 1) throw Error('Ambiguous target: '+selector+' '+matches.join('\n'))
    const id = Number(matches[0].match(/\[(\d+)\]/)[1])
    const result = await worker.evaluate(a => diagnosis.execute(a), { type: 'action', task_id: c.task_id, ss_id: c.ss_id, action: name, element_id: id, ...fields })
    results.push({ label, target: matches[0], ...result })
    console.log(JSON.stringify(results.at(-1)))
    assert.equal(result.status, 'executed', JSON.stringify(result))
    await page.waitForTimeout(500)
  }
  await page.locator('[data-target="#size_filter_dropdown_form"]:visible').click()
  await action('size-type', 'name=min_size', 'type', { text: '50' })
  results.push({ label: 'size-after-type', value: await page.locator('#size_filter_dropdown_form [name=min_size]').inputValue(), sizeVisible: await page.locator('#size_filter_dropdown_form').isVisible(), rentVisible: await page.locator('#rent_filter_dropdown_form').isVisible() })
  await action('size-apply', '>Anwenden', 'click')
  await page.waitForLoadState('domcontentloaded')
  await page.locator('[data-target="#size_filter_dropdown_form"]:visible').click()
  assert.equal(await page.locator('#size_filter_dropdown_form [name=min_size]').inputValue(), '50')
  assert.equal(await page.locator('#rent_filter_dropdown_form').isVisible(), false)
  results.push({ label: 'size-persisted', value: '50', url: page.url() })
  await page.locator('[data-target="#size_filter_dropdown_form"]:visible').click()
  await page.locator('[data-target="#extra_filters_form"]:visible').click()
  await page.locator('#date_from').scrollIntoViewIfNeeded()
  await action('date-type', 'name=date_from', 'type', { text: '01.02.2027' })
  results.push({ label: 'date-after-type', value: await page.locator('#date_from').inputValue(), calendar: await page.locator('.datepicker:visible').count() })
  await action('date-commit', 'name=date_from', 'press', { key: 'Tab' })
  results.push({ label: 'date-after-blur', value: await page.locator('#date_from').inputValue() })
  assert.equal(await page.locator('#date_from').inputValue(), '01.02.2027')
  await action('date-apply', '>Anwenden', 'click')
  await page.waitForLoadState('domcontentloaded')
  await page.locator('[data-target="#extra_filters_form"]:visible').click()
  assert.equal(await page.locator('#date_from').inputValue(), '01.02.2027')
  results.push({ label: 'date-persisted', value: '01.02.2027', url: page.url() })
} catch (error) { results.push({ error: error.message }); console.error(error.message); process.exitCode = 1 }
finally { await writeFile(resolve(output, 'live-result.json'), JSON.stringify({ results, events }, null, 2)); await context.tracing.stop({ path: resolve(output, 'live.trace.zip') }); await context.close() }
