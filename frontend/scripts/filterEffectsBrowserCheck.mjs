/** Local reproduction using production capture/executor via real Chromium CDP. */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from 'esbuild'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/filter-effects')
await mkdir(output, { recursive: true })
const baseline = process.argv.includes('--baseline')
// Reconstruct only the pre-fix typing path for a repeatable comparison. Capture,
// validation, clicks and receipts still use production code in both runs.
const plugins = baseline ? [{ name: 'legacy-input-reproduction', setup(builder) {
  builder.onLoad({ filter: /(?:screenshotTagger|uiActionExecution)\.ts$/ }, async ({ path }) => {
    let contents = await readFile(path, 'utf8')
    if (path.endsWith('screenshotTagger.ts')) {
      const start = contents.indexOf('        // Prepare only.')
      const end = contents.indexOf("      } else if (action.action === 'select')", start)
      assert(start > 0 && end > start)
      contents = contents.slice(0, start) + `        const result = await controller.inputText(action.element_id!, action.text!)
        if (!result.success) throw new Error('INPUT_FAILED')
        if (('value' in node ? String(node.value) : node.textContent) !== action.text) throw new Error('INPUT_NOT_RETAINED')
` + contents.slice(end)
    } else {
      const start = contents.indexOf("        if (action.action === 'type') {")
      const end = contents.indexOf("} else if (action.action === 'click') {", start)
      assert(start > 0 && end > start)
      contents = contents.slice(0, start) + "        if (action.action === 'click') {" + contents.slice(end + "} else if (action.action === 'click') {".length)
    }
    return { contents, loader: 'ts' }
  })
} }] : []
const tagger = (await build({ entryPoints: [resolve(root, 'frontend/scripts/screenshotTagger.ts')], bundle: true, write: false, format: 'iife', plugins })).outputFiles[0].text
const bundle = await build({ stdin: { contents: `export { annotatedScreenshot } from './browser-extension/src/annotatedScreenshot'; export { createUIActionExecution } from './browser-extension/src/uiActionExecution'`, resolveDir: root }, bundle: true, write: false, format: 'esm', platform: 'node', plugins, define: { __PROBE_TAGGER__: JSON.stringify(tagger) } })
const modulePath = resolve(output, 'executor.mjs')
await writeFile(modulePath, bundle.outputFiles[0].text)
const { annotatedScreenshot, createUIActionExecution } = await import(pathToFileURL(modulePath).href)
const browser = await chromium.launch({ channel: 'chromium', headless: true })
const events = [], results = []
const originalInfo = console.info, originalWarn = console.warn, originalError = console.error
console.info = console.warn = console.error = value => { try { events.push(JSON.parse(value)) } catch {} }
try {
  for (const mode of ['input', 'change', 'trusted', 'keyup', 'noop', ...(baseline ? [] : ['reject'])]) {
    const context = await browser.newContext()
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true })
    const page = await context.newPage()
    page.on('console', message => { try { events.push(JSON.parse(message.text())) } catch {} })
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><style>input,button{margin:20px;padding:12px}</style>
      <div id="filter"><label>Maximum rent<input id="maximum" type="number" value="0"></label><button id="apply">Apply</button></div><output id="result">0</output>
      <script>window.observed=[];let committed='0'; const field=document.querySelector('input');
      for(const type of ['focus','beforeinput','input','keyup','change','blur']) field.addEventListener(type,e=>{
        observed.push({type,trusted:e.isTrusted,value:field.value});
        if('${mode}'==='reject'&&type==='beforeinput') e.preventDefault();
        if('${mode}'==='input'&&type==='input'||'${mode}'==='change'&&type==='change'||'${mode}'==='trusted'&&type==='input'&&e.isTrusted||'${mode}'==='keyup'&&type==='keyup'&&e.isTrusted) committed=field.value;
        if('${mode}'==='keyup'&&type==='blur') field.value=committed;
      }); document.querySelector('button').onclick=()=>{document.querySelector('output').value=committed;document.querySelector('#filter').hidden=true;history.replaceState(null,'','?max='+committed)};</script>` }))
    await page.goto('https://www.wg-gesucht.de/local-fixture')
    const session = await context.newCDPSession(page)
    await session.send('Page.enable')
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const api = { tabs: { get: async () => ({ url: page.url() }) }, debugger: { attach: async () => {}, detach: async () => {}, sendCommand: (_target, method, params) => session.send(method, params) } }
    const task_id = crypto.randomUUID(), receipts = new Map()
    let saved
    const store = { getDelivery: async (_task, ss) => receipts.get(ss), updateDelivery: async (action, patch) => receipts.set(action.ss_id, { ...receipts.get(action.ss_id), ...patch }),
      getCapture: async () => saved, getInput: async () => ({ key: task_id, input: { target_sites: ['https://www.wg-gesucht.de/'] } }), getWorkflow: async () => undefined }
    const executor = createUIActionExecution(api, store, async () => true)
    async function act(action, id, fields = {}, expected = 'executed') {
      const ss_id = crypto.randomUUID()
      const capture = await annotatedScreenshot(api, 42, { task_id, ss_id })
      const line = capture.elements.content.split('\n').find(line => line.includes('id='+id))
      assert(line, capture.elements.content)
      saved = { ss_id, tab_id: 42, target_site: 'https://www.wg-gesucht.de/', capture_identity: { captureId: capture.elements.captureId, url: page.url(), timeOrigin: capture.elements.timeOrigin, executionContextId: capture.executionContextId } }
      assert.equal(await executor.execute({ type: 'action', task_id, ss_id, action, element_id: Number(line.match(/\[(\d+)\]/)[1]), ...fields }), expected)
    }
    await act('type', 'maximum', { text: '900' }, mode === 'reject' ? 'uncertain' : 'executed')
    if (mode === 'reject') {
      assert.equal(await page.locator('#maximum').inputValue(), '0')
      assert.equal([...receipts.values()].at(-1).reason, 'INPUT_NOT_RETAINED')
      results.push({ mode, effect: 'edit_rejected', observed: await page.evaluate(() => window.observed) })
      await context.tracing.stop({ path: resolve(output, `${mode}.trace.zip`) })
      await context.close()
      continue
    }
    assert.equal(await page.locator('#maximum').inputValue(), '900')
    await page.screenshot({ path: resolve(output, `${baseline ? 'baseline-' : ''}${mode}-typed.png`) })
    await act('click', 'apply')
    const applied = await page.locator('#result').textContent()
    const observed = await page.evaluate(() => window.observed)
    const effect = applied === '900' ? 'progress' : 'no_progress'
    results.push({ mode, applied, effect, observed, url: page.url() })
    await page.screenshot({ path: resolve(output, `${baseline ? 'baseline-' : ''}${mode}.png`) })
    assert.equal(applied, mode === 'noop' || baseline && mode !== 'input' ? '0' : '900')
    await context.tracing.stop({ path: resolve(output, `${baseline ? 'baseline-' : ''}${mode}.trace.zip`) })
    await context.close()
  }
  await writeFile(resolve(output, baseline ? 'baseline.json' : 'result.json'), JSON.stringify({ results, events }, null, 2))
} finally { console.info = originalInfo; console.warn = originalWarn; console.error = originalError; await browser.close() }
console.log(JSON.stringify({ ok: true, baseline, results }))
