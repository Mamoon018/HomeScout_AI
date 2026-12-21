/** Local UI/IndexedDB fixture only. No backend, listing site or LLM requests. */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from 'esbuild'
import { createServer } from 'node:http'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/ui-agent-steps')
await mkdir(output, { recursive: true })
const css = (await Promise.all((await readdir(resolve(root, 'frontend/dist/assets'))).filter(name => name.endsWith('.css')).map(name => readFile(resolve(root, 'frontend/dist/assets', name), 'utf8')))).join('\n')
const bundle = await build({ stdin: { contents: `
  import React,{useEffect,useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {UIAgentSteps} from './src/features/apartment-search/components/ui-agent-steps';
  import {useUIAgentSteps} from './src/features/apartment-search/hooks/useUIAgentSteps';
  const task_id='22345678-1234-4234-8234-123456789012',key='12345678-1234-4234-8234-123456789012';
  function Fixture(){
    const trace=useUIAgentSteps(task_id);
    const [taskState,setTaskState]=useState('collecting');
    useEffect(()=>{window.traceFixture={step({id,previous,image,element}){
      trace.recordCapture({task_id,ss_id:id,status:'completed',target_site:'https://www.apartments.com/',compact_element_map_file:id+'.json',annotated_screenshot:image});
      trace.recordAction({protocol_version:1,kind:'ui_action',key,task_id,ss_id:id,status:'executed',action:{type:'action',task_id,ss_id:id,action:'click',element_id:element,input_ss_ids:previous?[previous,id]:[id],assessment:previous?{previous_ss_id:previous,status:'progress',reason:'The filter was applied successfully.'}:null}});
    },pending({id,image}){
      trace.recordCapture({task_id,ss_id:id,status:'completed',target_site:'https://www.apartments.com/',compact_element_map_file:id+'.json',annotated_screenshot:image});
    },terminate(id){trace.recordAction({protocol_version:1,kind:'ui_action',key,task_id,ss_id:id,status:'failed',terminal:true,reason:'Backend task stalled'})},end:setTaskState}},[trace.recordCapture,trace.recordAction]);
    return <main className="mx-auto max-w-5xl p-4"><UIAgentSteps trace={trace} taskState={taskState} progress="Applying and verifying search filters" error={null}/></main>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
`, loader: 'tsx', resolveDir: resolve(root, 'frontend'), sourcefile: 'ui-agent-trace-fixture.tsx' }, bundle: true, write: false,
  format: 'iife', platform: 'browser', jsx: 'automatic', alias: { '@': resolve(root, 'frontend/src') }, define: { 'process.env.NODE_ENV': '"production"' } })
const server = createServer((request, response) => {
  response.setHeader('content-type', 'text/html; charset=utf-8')
  if (request.url === '/fixture.js') { response.setHeader('content-type', 'text/javascript'); response.end(bundle.outputFiles[0].text); return }
  if (request.url === '/style.css') { response.setHeader('content-type', 'text/css'); response.end(css); return }
  if (request.url.startsWith('/apartment')) {
    response.end('<!doctype html><body style="font:24px system-ui;background:#f6f7ed;padding:40px"><h1>Apartment search</h1><p>New York · Under $2500 · '+(request.url.includes('after')?'Filter selected':'Choose a filter')+'</p><button style="padding:16px">Apply filters</button><article style="margin-top:24px;padding:24px;border:2px solid #ccc">Fixture apartment near the river</article>'); return
  }
  response.end('<!doctype html><html class="theme-olive"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/fixture.js"></script></html>')
})
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
let browser
try {
  browser = await chromium.launch({ channel: 'chromium', headless: true })
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 } })
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  const source = await context.newPage(), origin = `http://127.0.0.1:${server.address().port}`
  await source.goto(origin + '/apartment')
  const before = 'data:image/png;base64,' + (await source.screenshot()).toString('base64')
  await source.goto(origin + '/apartment?after')
  const after = 'data:image/png;base64,' + (await source.screenshot()).toString('base64')
  await source.close()
  const page = await context.newPage(), errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(origin)
  await page.waitForFunction(() => !!window.traceFixture)
  const first = randomUUID(), second = randomUUID()
  const step = data => page.evaluate(data => window.traceFixture.step(data), data)
  await step({ id: first, previous: null, image: before, element: 12 })
  await page.getByText('Click element 12.', { exact: true }).waitFor()
  await step({ id: second, previous: first, image: after, element: 18 })
  await page.getByAltText(`1. Before this action screenshot ${second}`).waitFor()
  assert.equal(await page.locator('img').count(), 1)
  assert.equal(await page.getByAltText(`1. Before this action screenshot ${second}`).getAttribute('src'), after)
  await page.getByText('Awaiting verification', { exact: true }).waitFor()
  const initialHeight = await page.locator('main').evaluate(node => node.scrollHeight)
  let previous = second
  for (let i = 0; i < 20; i++) { const id = randomUUID(); await step({ id, previous, image: after, element: 100 + i }); previous = id }
  await page.getByText('Click element 119.', { exact: true }).waitFor()
  assert.equal(await page.locator('img').count(), 1)
  assert(Math.abs(await page.locator('main').evaluate(node => node.scrollHeight) - initialHeight) < 100, 'History must not grow page height per turn')
  await page.getByRole('combobox', { name: 'Select UI agent step' }).click()
  await page.getByRole('option', { name: 'Step 1 of 22', exact: true }).click()
  await page.getByText('Click element 12.', { exact: true }).waitFor()
  await page.getByAltText(`3. After this action screenshot ${second}`).waitFor()
  assert.equal(await page.locator('img').count(), 2)
  assert.equal(await page.getByAltText(`1. Before this action screenshot ${first}`).getAttribute('src'), before)
  assert.equal(await page.getByAltText(`3. After this action screenshot ${second}`).getAttribute('src'), after)
  await page.getByText('Progress observed', { exact: true }).waitFor()
  const newest = randomUUID()
  await step({ id: newest, previous, image: after, element: 500 })
  await page.getByText('Click element 12.', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Follow latest', exact: true }).click()
  await page.getByText('Click element 500.', { exact: true }).waitFor()
  assert.equal(await page.locator('img').count(), 1)
  await page.getByText('Awaiting verification', { exact: true }).waitFor()
  // Capture a completed step so both screenshots and its own outcome are visible.
  await page.getByRole('button', { name: 'Previous', exact: true }).click()
  await page.getByText('Progress observed', { exact: true }).waitFor()
  await page.screenshot({ path: resolve(output, 'desktop.png'), fullPage: true })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: resolve(output, 'mobile.png'), fullPage: true })
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Mobile layout must not overflow horizontally')
  assert.equal(await page.getByText('Column-2: collected listings info', { exact: true }).count(), 0)
  await page.getByRole('button', { name: 'Follow latest', exact: true }).click()
  const pendingId = randomUUID()
  await page.evaluate(({ id, image }) => window.traceFixture.pending({ id, image }), { id: pendingId, image: before })
  await page.getByText('Waiting for the agent decision', { exact: true }).waitFor()
  await page.evaluate(() => window.traceFixture.end('stalled'))
  await page.getByText('Task ended — no agent decision received.', { exact: true }).waitFor()
  await page.getByText('Not verified', { exact: true }).waitFor()
  assert.equal(await page.getByText(/Waiting for|Preparing this screenshot|Awaiting verification/).count(), 0)
  assert.equal(await page.getByText('Applying and verifying search filters', { exact: true }).count(), 0)
  assert.equal(await page.locator('img').count(), 1)
  await page.screenshot({ path: resolve(output, 'terminal-mobile.png'), fullPage: true })
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.screenshot({ path: resolve(output, 'terminal-desktop.png'), fullPage: true })
  await page.evaluate(id => { window.traceFixture.end('collecting'); window.traceFixture.terminate(id) }, pendingId)
  await page.getByText('Not verified', { exact: true }).waitFor()
  assert.equal(await page.getByText('Action unavailable', { exact: true }).count(), 0)
  assert.equal(await page.getByText(/Waiting for|Preparing this screenshot|Awaiting verification/).count(), 0)
  await page.getByRole('button', { name: 'Previous', exact: true }).click()
  await page.getByText('Click element 500.', { exact: true }).waitFor()
  assert.deepEqual(errors, [])
  const result = { ok: true, steps: 24, exactBeforeAfterPair: true, outcomeMatchesSelectedAction: true, pendingOutcomeShown: true, manualSelectionPreserved: true, boundedHeight: true, mobileOverflow: false, terminalPendingDecisionShown: true, extensionOnlyTerminationUnverified: true, historicalActionPreserved: true, liveApiCalls: false }
  await writeFile(resolve(output, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally {
  await browser?.close()
  await new Promise(resolveClose => server.close(resolveClose))
}
