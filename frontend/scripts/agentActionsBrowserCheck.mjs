/** Original extension executor + real capture helper + IndexedDB in inactive Chromium tabs.
 * Local fixture only; no backend, real listings, or installed browser profile is used.
 * Run after npm run build:extension: node scripts/agentActionsBrowserCheck.mjs
 */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from 'esbuild'
import { createServer } from 'node:https'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/agent-actions')
await mkdir(output, { recursive: true })
const scratch = resolve(root, '.tmp/extension-browser-profile/agent-actions')
await mkdir(scratch, { recursive: true })
const run = await mkdtemp(resolve(scratch, 'run-'))
const extension = resolve(run, 'extension')
await cp(resolve(root, 'browser-extension/dist'), extension, { recursive: true })
const tagger = (await build({ entryPoints: [resolve(root, 'frontend/scripts/screenshotTagger.ts')], bundle: true, write: false, format: 'iife', target: 'chrome116' })).outputFiles[0].text
await build({ stdin: { contents: `
  import { annotatedScreenshot } from './browser-extension/src/annotatedScreenshot';
  import { createUIActionExecution } from './browser-extension/src/uiActionExecution';
  import { createExecutionStore, compactMapFile } from './browser-extension/src/executionStore';
  import { createListingCollection } from './browser-extension/src/listingCollection';
  import { createWorkflowRunner } from './browser-extension/src/workflowRunner';
  import { createTargetSiteExecution } from './browser-extension/src/targetSiteExecution';
  import { initialWorkflow } from './browser-extension/src/queueDiscovery';
  const store = createExecutionStore(indexedDB, 'agent-actions-browser-check');
  const task_id = crypto.randomUUID(), key = crypto.randomUUID();
  const executor = createUIActionExecution(chrome, store, async () => true);
  export async function upgradeLegacyState() {
    const name='legacy-queue-metadata-browser-check', id=crypto.randomUUID(), ss=crypto.randomUUID();
    const legacy={...initialWorkflow(id),phase:'collecting',filter_revision:crypto.randomUUID(),queue_version:2,
      entries:[{url:'https://www.apartments.com/fixture/aaaaaa0/',ss_id:ss}],
      queue_receipt:{ss_id:ss,queue_version:2,saved:true}};
    legacy.queue_ack={task_id:id,kind:'queue',filter_revision:legacy.filter_revision,queue_version:2,saved:true,successful:0,failed:0};
    const artifact={url:legacy.entries[0].url,captured_at:'2026-12-16T00:00:00.000000Z',status:'success',text:'Preserved local text',screenshot:'data:image/png;base64,iVBORw0KGgo=',reason:null};
    const old=await new Promise((resolve,reject)=>{
      const request=indexedDB.open(name,3);
      request.onupgradeneeded=()=>{
        for(const table of ['task_inputs','captures','workflows'])request.result.createObjectStore(table,{keyPath:'task_id'});
        request.result.createObjectStore('deliveries',{keyPath:['task_id','ss_id']});
        request.result.createObjectStore('listing_data',{keyPath:['task_id','url']});
      };
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    await new Promise((resolve,reject)=>{
      const tx=old.transaction(['workflows','captures','listing_data'],'readwrite');
      tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);
      tx.objectStore('workflows').put(legacy);
      tx.objectStore('captures').put({task_id:id,ss_id:ss,annotated_screenshot:'preserved screenshot',workflow:{filter_revision:legacy.filter_revision,queue_version:2,queue_receipt:legacy.queue_receipt}});
      tx.objectStore('listing_data').put({task_id:id,...artifact});
    });
    old.close();
    const upgraded=createExecutionStore(indexedDB,name);
    const result={workflow:await upgraded.getWorkflow(id),capture:await upgraded.getCapture(id),outcomes:await upgraded.getListings(id),artifact};
    await upgraded.close();return result;
  }
  export async function capture(tabId) {
    await chrome.debugger.attach({ tabId }, '1.3');
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true });
      const capture = await annotatedScreenshot(chrome, tabId);
      const ss_id = crypto.randomUUID();
      const target_site = new URL(capture.elements.url).origin + '/';
      await store.acceptInput({ task_id, key, origin: 'https://localhost:5173', frontend_tab_id: tabId,
        input: { version: 1, requirements: 'Local action fixture', target_sites: [target_site] } });
      const record = { task_id, ss_id, status: 'completed', target_site, tab_id: tabId,
        listing_links: capture.elements.listing_links, page_loading: capture.elements.loading,
        annotated_screenshot: capture.screenshot, compact_element_map_file: ss_id + '.json',
        capture_identity: { captureId: capture.elements.captureId, url: capture.elements.url, timeOrigin: capture.elements.timeOrigin, executionContextId: capture.executionContextId } };
      await store.saveCapture({...record, compact_element_map:compactMapFile(capture.elements,record)});
      return { type: 'action', task_id, ss_id, elements: capture.elements, screenshot: capture.screenshot };
    } finally {
      await chrome.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
      await chrome.debugger.detach({ tabId });
    }
  }
  export async function execute(action) {
    const status = await executor.execute(action);
    return { status, receipt: await store.getDelivery(action.task_id, action.ss_id) };
  }
  export async function discovery() { return store.updateWorkflow(task_id, state => ({ ...state, phase: 'queue_discovery' })); }
  export async function queueState() { return store.getWorkflow(task_id); }
  export async function collect() {
    const state = await store.updateWorkflow(task_id, state => ({ ...state, phase: 'collecting', entries: Array.from({length:12},(_,i)=>({url:'https://www.apartments.com/listing-'+i+'/'+String(i).padStart(7,'a')+'/',ss_id:crypto.randomUUID()})),
      queue_ack:{task_id,kind:'queue',saved:true,successful:0,failed:0} }));
    const collector = createListingCollection(chrome,store,async()=>true);
    const outcomes = await collector.collect(state);
    return {outcomes:outcomes.map(({screenshot,text,...rest})=>({...rest,screenshotSaved:!!screenshot,textSaved:!!text})),state:await store.getWorkflow(task_id)};
  }
  export async function runWorkflow(tabId) {
    await store.deleteTask(task_id);
    await capture(tabId);
    const saves=[],notifications=[];
    const client={reportWorking:async()=> 'continue',reportStuck:async()=>{throw new Error('Unexpected stuck result')},saveCollection:async(id,key,content)=>{
      saves.push(content.kind);
      return {task_id:id,kind:content.kind,saved:true,
        successful:content.listings?.filter(item=>item.status==='success').length??0,failed:content.listings?.filter(item=>item.status==='failure').length??0};
    }};
    let runner;
    const execution=createTargetSiteExecution(chrome,store,()=>{});
    const transport={stopped:new Set(),deliver:async()=>{
      const state=await store.getWorkflow(task_id),current=await store.getCapture(task_id);
      const assessment=state.last_action?{previous_ss_id:state.last_action.ss_id,status:'progress',reason:'Offline fixture operation succeeded'}:null;
      // Offline stand-in for the agent's image/title choice, not a production DOM rule.
      const fixtureIds=new Set(current.annotated_screenshot ? (JSON.parse(await current.compact_element_map.text()).data.content).split(String.fromCharCode(10))
        .filter(line=>line.includes('id=listing1')||line.includes('id=listing2')).map(line=>Number(line.split('[')[1].split(']')[0])) : []);
      const selectedLinks=current.listing_links.filter(link=>fixtureIds.has(link.element_id));
      const fields=state.phase==='filtering'?{action:'filters_ready'}:!state.entries.length&&!selectedLinks.length?{action:'queue_complete',evidence:'zero_results',text:'The settled fixture explicitly reports no results'}:!state.entries.length?{action:'queue_listings',listing_element_ids:selectedLinks.map(link=>link.element_id)}:
        {action:'queue_complete',evidence:'total_reconciled',expected_total:state.entries.length,text:'All local fixture results accounted for'};
      const action={type:'action',task_id,ss_id:current.ss_id,assessment,...fields};
      await runner.prepare(action);
      const result=await executor.execute(action);
      if(result!=='executed')throw new Error('Offline workflow action failed: '+JSON.stringify(await store.getDelivery(task_id,current.ss_id)));
    }};
    runner=createWorkflowRunner(chrome,store,client,execution,transport,(_input,reason,failed)=>notifications.push({reason,failed}));
    await runner.run(task_id);
    return {saves,notifications,state:await store.getWorkflow(task_id),retainedArtifacts:(await store.getListings(task_id)).length};
  }
`, resolveDir: root, sourcefile: 'agent-actions-browser-harness.js' }, bundle: true, format: 'esm', target: 'chrome116', outfile: resolve(extension, 'action-check.js'), define: { __PROBE_TAGGER__: JSON.stringify(tagger) } })
// Test-only entry added to the isolated package copy. Production files stay untouched.
const workerPath = resolve(extension, 'serviceWorker.js')
await writeFile(workerPath, `import * as actionCheck from './action-check.js'; globalThis.__agentActionsCheck = actionCheck;\n` + await readFile(workerPath, 'utf8'))

const server = createServer({ cert: await readFile(resolve(root, 'backend/certs/localhost+1.pem')), key: await readFile(resolve(root, 'backend/certs/localhost+1-key.pem')) }, (request, response) => {
  const wg = request.headers.host === 'www.wg-gesucht.de';
  const asset = new URL(request.url, 'https://www.wg-gesucht.de').searchParams.get('asset_id');
  if (wg && asset) { response.writeHead(302, { Location: '/wg-zimmer-in-Berlin.' + asset + '.html' }); response.end(); return; }
  if (wg && request.url === '/14393093.html') { response.writeHead(302, { Location: '/wg-zimmer-in-Berlin.14393093.html' }); response.end(); return; }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  if(request.url.startsWith('/listing-1/')) {response.end('<!doctype html><title>Blocked fixture</title><p>Access denied</p>');return;}
  if(request.url==='/zero') {response.end('<!doctype html><title>No results</title><h1>No results found</h1><p>There are no apartments matching these filters.</p>');return;}
  response.end(`<!doctype html><title>Agent actions fixture</title><style>body{margin:20px}button,input,select{margin:8px}#scroller{width:300px;height:120px;overflow:auto;border:1px solid}#spacer{height:1800px}</style>
    <h1>${request.url === '/next' ? 'Next page' : 'Action fixture'}</h1>
    <form onsubmit="event.preventDefault();document.querySelector('#submitted').textContent='submitted '+event.isTrusted">
    <input id="query" aria-label="Query" value="initial">
    <button id="go" type="button" onclick="window.clickCount=(window.clickCount||0)+1;document.querySelector('#clicked').textContent='clicked '+event.isTrusted">Apply</button>
    <select id="size" aria-label="Size" onchange="document.querySelector('#selected').textContent=this.value"><option value="studio">Studio</option><option value="one">One bedroom</option><optgroup label="Disabled" disabled><option value="disabled">Disabled option</option></optgroup></select>
    <a id="next" href="/next">Next page</a><p id="clicked"></p><p id="selected"></p><p id="submitted"></p></form>
    <a id="listing1" href="${wg ? '/wg-zimmer-in-Berlin.8.0.1.0.html?asset_id=14393093&pu=123' : '/first-apartment/abc1234/?unit=1'}"><img width="32" height="32" alt="First apartment photo">First apartment</a>
    <a id="listing2" href="${wg ? '/wg-zimmer-in-Berlin.14393094.html' : '/second-apartment/def5678/?unit=2'}"><h2 style="display:inline">Second apartment</h2></a>
    ${wg ? '<a href="/wg-zimmer-in-Berlin.8.0.1.1.html">Next results page</a><a href="https://www.apartments.com/sponsored/abc1234/">Sponsored other site</a>' : ''}
    <div id="rentFilter"><input id="maximum" aria-label="Maximum rent" type="number" value="0" onchange="if(event.isTrusted)window.committedRent=this.value">
    <button id="applyRent" onclick="document.querySelector('#appliedRent').textContent=window.committedRent||'0';document.querySelector('#rentFilter').hidden=true">Apply rent</button></div><output id="appliedRent">0</output>
    <div id="scroller" role="region" tabindex="0" aria-label="Scrollable container"><div style="height:900px">Container content</div></div><div id="spacer"></div>`)
})
await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen))
let context
const results = []
try {
  context = await chromium.launchPersistentContext(resolve(run, 'profile'), { channel: 'chromium', headless: true, ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--ignore-certificate-errors', `--host-resolver-rules=MAP www.apartments.com 127.0.0.1:${server.address().port}, MAP www.wg-gesucht.de 127.0.0.1:${server.address().port}`, '--no-proxy-server'] })
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  const upgraded = await worker.evaluate(() => globalThis.__agentActionsCheck.upgradeLegacyState())
  for (const value of [upgraded.workflow, upgraded.workflow.queue_receipt, upgraded.workflow.queue_ack, upgraded.capture.workflow, upgraded.capture.workflow.queue_receipt]) {
    assert(!Object.hasOwn(value, 'filter_revision'))
    assert(!Object.hasOwn(value, 'queue_version'))
  }
  assert.equal(upgraded.workflow.phase, 'collecting')
  assert.equal(upgraded.capture.annotated_screenshot, 'preserved screenshot')
  assert.deepEqual(upgraded.outcomes, [upgraded.artifact])
  results.push({ action:'legacy-state-upgrade', artifactsPreserved:true, obsoleteMetadataRemoved:true })
  const executionTab = await worker.evaluate(async () => chrome.tabs.create({ url: 'https://www.apartments.com/', active: false }))
  let page
  for (let attempt = 0; attempt < 50 && !page; attempt++) {
    page = context.pages().find(candidate => candidate.url().startsWith('https://www.apartments.com/'))
    if (!page) await new Promise(resolveWait => setTimeout(resolveWait, 100))
  }
  assert(page, 'Execution page missing')
  await page.waitForLoadState('load')
  const work = await context.newPage()
  await work.goto('data:text/html,<textarea id="work"></textarea>')
  await work.locator('#work').fill('User work remains here')
  const active = () => worker.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id)
  const initialActive = await active()
  let observation
  const capture = async () => {
    observation = await worker.evaluate(async tabId => globalThis.__agentActionsCheck.capture(tabId), executionTab.id)
    return observation
  }
  const elementId = name => {
    const line = observation.elements.content.split('\n').find(line => new RegExp(`id=${name}(?:[ >]|$)`).test(line))
    assert(line, `Missing indexed element ${name}: ${observation.elements.content}`)
    return Number(line.match(/\[(\d+)\]/)[1])
  }
  async function send(fields, expected = 'executed', base = observation) {
    const action = { type: base.type, task_id: base.task_id, ss_id: base.ss_id, element_id: null, text: null, value: null, key: null, direction: null, pixels: null, url: null, ...fields }
    const result = await worker.evaluate(async action => globalThis.__agentActionsCheck.execute(action), action)
    assert.equal(result.status, expected, JSON.stringify(result))
    results.push({ action: fields.action, status: result.status, reason: result.receipt.reason })
    return result
  }

  await capture()
  await send({ action: 'type', element_id: elementId('query'), text: 'New York under $2500' })
  assert.equal(await page.locator('#query').inputValue(), 'New York under $2500')
  await capture(); await send({ action: 'type', element_id: elementId('maximum'), text: '900' })
  await capture(); await send({ action: 'click', element_id: elementId('applyRent') })
  assert.equal(await page.locator('#appliedRent').textContent(), '900', 'Packaged extension must commit the filter through a trusted change event')
  results.push({ action: 'filter_effect_verified', applied: '900' })
  await capture(); await send({ action: 'type', element_id: elementId('query'), text: '' })
  assert.equal(await page.locator('#query').inputValue(), '')
  await capture(); const click = { action: 'click', element_id: elementId('go') }; await send(click); await send(click)
  assert.equal(await page.locator('#clicked').textContent(), 'clicked true')
  assert.equal(await page.evaluate(() => window.clickCount), 1)
  await capture(); await send({ action: 'select', element_id: elementId('size'), value: 'one' })
  assert.equal(await page.locator('#size').inputValue(), 'one')
  assert.equal(await page.locator('#selected').textContent(), 'one')
  await capture(); await send({ action: 'select', element_id: elementId('size'), value: 'disabled' }, 'failed')
  assert.equal(await page.locator('#size').inputValue(), 'one')
  await capture(); await send({ action: 'press', element_id: elementId('query'), key: 'Enter' })
  await page.waitForFunction(() => document.querySelector('#submitted').textContent === 'submitted true')
  await capture(); await send({ action: 'press', element_id: elementId('query'), key: 'a' })
  assert.equal(await page.locator('#query').inputValue(), 'a')
  await capture(); await send({ action: 'press', element_id: elementId('query'), key: 'Tab' })
  assert.equal(await page.evaluate(() => document.activeElement.id), 'go')
  await capture(); await send({ action: 'scroll', element_id: elementId('scroller'), direction: 'down', pixels: 200 })
  assert((await page.locator('#scroller').evaluate(node => node.scrollTop)) > 0)
  await capture(); await send({ action: 'scroll', direction: 'down', pixels: 500 })
  assert((await page.evaluate(() => scrollY)) > 0)
  await capture(); await send({ action: 'scroll', direction: 'up', pixels: 500 })
  await page.evaluate(() => scrollTo(0, 0))
  await capture(); const staleId = elementId('query')
  await page.locator('#query').evaluate(node => node.replaceWith(node.cloneNode(true)))
  await send({ action: 'type', element_id: staleId, text: 'wrong' }, 'failed')
  assert.equal(await page.locator('#query').inputValue(), 'a')
  await capture(); const coveredId = elementId('go')
  await page.evaluate(() => { const cover = document.createElement('div'); cover.id = 'cover'; cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:white'; document.body.append(cover) })
  await send({ action: 'click', element_id: coveredId }, 'failed')
  assert.equal(await page.evaluate(() => window.clickCount), 1)
  await page.locator('#cover').evaluate(node => node.remove())
  await capture(); const old = observation
  await page.reload(); await page.waitForLoadState('load')
  await send({ action: 'click', element_id: coveredId }, 'failed', old)
  await capture(); await send({ action: 'navigate', url: 'https://www.apartments.com/next' })
  await page.waitForURL('https://www.apartments.com/next'); await page.waitForLoadState('load')
  await capture(); await send({ action: 'back' })
  await page.waitForURL('https://www.apartments.com/'); await page.waitForLoadState('load')
  await capture(); await send({ action: 'click', element_id: elementId('next') })
  await page.waitForURL('https://www.apartments.com/next')
  await page.waitForLoadState('load')
  await worker.evaluate(async () => globalThis.__agentActionsCheck.discovery())
  await capture()
  assert(observation.elements.listing_links.length>=3,'Capture must expose usable link candidates without filtering their URL shapes')
  const queueIds=[elementId('listing1'),elementId('listing2')]
  const queued={action:'queue_listings',listing_element_ids:queueIds}
  await send(queued);await send(queued)
  const queuedState=await worker.evaluate(async()=>globalThis.__agentActionsCheck.queueState())
  assert.equal(queuedState.entries.length,2)
  assert.equal(queuedState.queue_receipt.saved,true)
  assert(!queuedState.entries.some(entry=>entry.url==='https://www.apartments.com/next'),'Navigation candidates must not be automatically queued')
  assert(queuedState.entries[0].url.includes('?unit='),'Query identity must be preserved')
  assert.equal(page.url(),'https://www.apartments.com/next','Queueing must not navigate')
  await capture()
  const staleLink=elementId('listing1')
  await page.locator('#listing1').evaluate(node=>node.href='https://www.apartments.com/changed/xyz1234/')
  await send({action:'queue_listings',listing_element_ids:[staleLink]},'failed')
  const collected=await worker.evaluate(async()=>globalThis.__agentActionsCheck.collect())
  assert.equal(collected.outcomes.length,12)
  assert.equal(collected.outcomes.filter(item=>item.status==='success').length,11)
  assert.equal(collected.outcomes.filter(item=>item.status==='failure').length,1)
  assert(collected.outcomes.filter(item=>item.status==='success').every(item=>item.screenshotSaved&&item.textSaved))
  assert.equal(collected.state.worker_tabs.length,0,'Owned collection tabs must close after saving')
  const workflow=await worker.evaluate(async tabId=>globalThis.__agentActionsCheck.runWorkflow(tabId),executionTab.id)
  assert.deepEqual(workflow.saves,['queue','data'],'Only the complete queue and final data may upload')
  assert.equal(workflow.state.phase,'data_saved')
  assert.equal(workflow.state.data_ack.successful,2)
  assert.equal(workflow.retainedArtifacts,0,'Only acknowledged payloads may be released')
  assert(!workflow.notifications.some(item=>item.failed),'The offline workflow must finish without terminal failure')
  await page.goto('https://www.apartments.com/zero');await page.waitForLoadState('load')
  const zero=await worker.evaluate(async tabId=>globalThis.__agentActionsCheck.runWorkflow(tabId),executionTab.id)
  assert.equal(zero.state.phase,'data_saved','A static explicit zero-results page must support an empty queue')
  assert.equal(zero.state.entries.length,0)
  assert.equal(zero.state.data_ack.successful+zero.state.data_ack.failed,0)
  const wgTab = await worker.evaluate(async () => chrome.tabs.create({ url: 'https://www.wg-gesucht.de/', active: false }))
  const wgPage = context.pages().find(candidate => candidate.url().startsWith('https://www.wg-gesucht.de/'))
    ?? await context.waitForEvent('page', { predicate: candidate => candidate.url().startsWith('https://www.wg-gesucht.de/') })
  await wgPage.waitForLoadState('load')
  const wgWorkflow = await worker.evaluate(async tabId => globalThis.__agentActionsCheck.runWorkflow(tabId), wgTab.id)
  assert.equal(wgWorkflow.state.phase, 'data_saved', 'WG-Gesucht must complete the original workflow')
  assert.equal(wgWorkflow.state.data_ack.successful, 2, 'WG pagination and links to other sites must not enter the queue')
  assert(wgWorkflow.state.entries.some(entry => entry.url.includes('asset_id=14393093')), 'Query-based image link must enter the queue unchanged')
  assert(wgWorkflow.state.entries.every(entry => entry.url.startsWith('https://www.wg-gesucht.de/')))
  assert.equal(await active(), initialActive, 'Action activated the execution tab')
  assert.equal(await work.locator('#work').inputValue(), 'User work remains here')
  assert.equal(await page.locator('#playwright-highlight-container').count(), 0)
  const report = { ok: true, actions: [...new Set(results.map(result => result.action))], checks: results, backgroundPreserved: true, duplicateClickPrevented: true, capturedLinksResolved:true,staleHrefRejected:true, queueDeduplicated:true, collected:collected.outcomes,workflow:{saves:workflow.saves,phase:workflow.state.phase,successful:workflow.state.data_ack.successful,retainedArtifacts:workflow.retainedArtifacts},zeroResults:zero.state.phase==='data_saved',wgGesucht:{phase:wgWorkflow.state.phase,successful:wgWorkflow.state.data_ack.successful} }
  await writeFile(resolve(output, 'result.json'), JSON.stringify(report, null, 2))
  await writeFile(resolve(output, 'last-observation.png'), Buffer.from(observation.screenshot.split(',')[1], 'base64'))
  console.log(JSON.stringify(report, null, 2))
} finally {
  if (context) await context.close()
  await new Promise(resolveClose => server.close(resolveClose))
}
