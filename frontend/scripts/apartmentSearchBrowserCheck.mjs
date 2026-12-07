/**
 * Playwright MCP acceptance runner. Install isolated tools from the repository root:
 * npm install --prefix .tmp/apartment-search-tools --no-save @playwright/mcp @modelcontextprotocol/sdk
 * Start the backend sample with --serve, and Vite on 127.0.0.1:5175 with AUTH_API_PROXY_TARGET=http://127.0.0.1:8001.
 * Run from the repository root: node frontend/scripts/apartmentSearchBrowserCheck.mjs
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { Client } from '../../.tmp/apartment-search-tools/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js'
import { StdioClientTransport } from '../../.tmp/apartment-search-tools/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/apartment-search')
await mkdir(output, { recursive: true })
const client = new Client({ name: 'apartment-search-acceptance', version: '1.0' })
const transport = new StdioClientTransport({ command: process.execPath, args: [resolve(root, '.tmp/apartment-search-tools/node_modules/@playwright/mcp/cli.js'), '--headless', '--browser=msedge', '--isolated', '--ignore-https-errors', '--viewport-size=1440,1000', `--output-dir=${output}`], cwd: root })
const results = []
async function call(name, args) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 })
  const text = result.content?.filter((item) => item.type === 'text').map((item) => item.text).join('\n') ?? ''
  if (result.isError) throw new Error(`${name}: ${text}`)
  return text
}
async function check(name, code) {
  const text = await call('browser_run_code_unsafe', { code })
  results.push({ name, result: text })
  console.log(`PASS ${name}\n${text.slice(0, 1800)}`)
}

try {
  await client.connect(transport)
  const tools = (await client.listTools()).tools
  if (!tools.some((tool) => tool.name === 'browser_run_code_unsafe')) throw new Error('Playwright MCP code tool unavailable')
  await call('browser_navigate', { url: 'https://127.0.0.1:5175/api/__sample/session' })
  await call('browser_navigate', { url: 'https://127.0.0.1:5175/apartment_search?apartment_demo=1' })
  console.log(await call('browser_snapshot', {}))
  await check('theme, initial controls, rapid Start, authoritative cancellation', `async (page) => {
    const requests = []; page.on('request', request => { if (request.url().includes('/api/apartment-search/')) requests.push({method: request.method(), url: request.url()}); });
    page.__apartmentRequests = requests;
    if (!await page.getByRole('button', {name:'Cancel search', exact:true}).isDisabled()) throw new Error('Cancel enabled before confirmation');
    if (!await page.locator('html').evaluate(el => el.classList.contains('theme-olive'))) throw new Error('Existing theme missing');
    await page.screenshot({path: ${JSON.stringify(resolve(output, 'ready.png'))}, fullPage:true});
    await page.getByRole('button', {name:'Start Search',exact:true}).evaluate(button => { button.click(); button.click(); });
    await page.getByRole('heading', {name:'Search in progress',exact:true}).waitFor();
    if (requests.filter(r => r.method === 'POST' && r.url.endsWith('/tasks')).length !== 1) throw new Error('Repeated Start created duplicate request');
    await page.getByRole('button', {name:'Cancel search',exact:true}).click();
    await page.getByRole('heading', {name:'Search cancelled',exact:true}).waitFor();
    if (!await page.getByRole('button', {name:'Start Search',exact:true}).isEnabled()) throw new Error('Start not restored');
    if (await page.getByText('Stopped', {exact:true}).count() !== 1) throw new Error('Cancelled stage incorrectly completed');
    return {creationRequests:1, final:'cancelled', timeline:'Stopped'};
  }`)
  await check('real HTTP stage progression, rotation, completion, timer stop, no results', `async (page) => {
    await page.getByRole('button', {name:'Start Search',exact:true}).click();
    await page.getByRole('heading', {name:'Search in progress',exact:true}).waitFor();
    const first = await page.locator('[aria-live="off"]').innerText();
    await page.waitForTimeout(5200);
    const second = await page.locator('[aria-live="off"]').innerText();
    if (first === second) throw new Error('Message did not rotate');
    await page.waitForTimeout(25500);
    if (await page.getByText('Completed', {exact:true}).count() !== 1) throw new Error('Previous observed stage not completed');
    await page.screenshot({path:${JSON.stringify(resolve(output, 'active.png'))},fullPage:true});
    await page.getByRole('heading', {name:'Search completed',exact:true}).waitFor({timeout:20000});
    const requests = page.__apartmentRequests;
    const count = requests.length;
    await page.waitForTimeout(10500);
    if (requests.length !== count) throw new Error('Polling continued after terminal state');
    if (requests.some(r => r.url.endsWith('/results'))) throw new Error('Results requested');
    await page.screenshot({path:${JSON.stringify(resolve(output, 'completed.png'))},fullPage:true});
    return {messagesRotated:true, final:'Search completed', terminalPollingStopped:true, resultsRequests:0};
  }`)
  await check('lost creation confirmation replays original key and input', `async (page) => {
    const bodies = []; let lost = true;
    await page.route('**/api/apartment-search/tasks', async route => {
      bodies.push(route.request().postDataJSON());
      if (lost) { lost = false; await route.fetch(); await route.abort('failed'); }
      else await route.continue();
    });
    await page.getByRole('button', {name:'Start Search',exact:true}).click();
    await page.getByRole('button', {name:'Retry initiation',exact:true}).waitFor();
    await page.getByRole('button', {name:'Retry initiation',exact:true}).click();
    await page.getByRole('heading', {name:'Search in progress',exact:true}).waitFor();
    if (JSON.stringify(bodies[0]) !== JSON.stringify(bodies[1])) throw new Error('Retry changed captured intent');
    await page.unroute('**/api/apartment-search/tasks');
    await page.getByRole('button', {name:'Cancel search',exact:true}).click();
    await page.getByRole('heading', {name:'Search cancelled',exact:true}).waitFor();
    return {sameKey:true, sameInput:true, final:'cancelled'};
  }`)
  await check('malformed poll preserves progress; reconnect coalesces; mobile layout', `async (page) => {
    let active = 0, maxActive = 0, bad = true;
    await page.route('**/api/apartment-search/tasks/*/status', async route => {
      active++; maxActive = Math.max(maxActive, active);
      if (bad) await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({state:'collecting'})});
      else await route.continue();
      active--;
    });
    await page.getByRole('button', {name:'Start Search',exact:true}).click();
    await page.getByText('Updates temporarily unavailable', {exact:true}).waitFor();
    if (await page.getByRole('list', {name:'Observed search stages'}).getByRole('listitem').count() !== 1) throw new Error('Confirmed progress lost');
    bad = false;
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await page.getByText('Updates temporarily unavailable', {exact:true}).waitFor({state:'hidden',timeout:15000});
    if (maxActive !== 1) throw new Error('Status reads overlapped');
    await page.setViewportSize({width:390,height:844});
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw new Error('Mobile horizontal overflow');
    await page.screenshot({path:${JSON.stringify(resolve(output, 'mobile.png'))},fullPage:true});
    await page.getByRole('button', {name:'Cancel search',exact:true}).click();
    await page.getByRole('heading', {name:'Search cancelled',exact:true}).waitFor();
    await page.unroute('**/api/apartment-search/tasks/*/status');
    return {confirmedProgressPreserved:true, recovered:true, maxConcurrentStatus:maxActive, mobileOverflow:false};
  }`)
  await check('page exit cleans timers and production-style unavailable capability', `async (page) => {
    await page.getByRole('button', {name:'Start Search',exact:true}).click();
    await page.getByRole('heading', {name:'Search in progress',exact:true}).waitFor();
    await page.goto('https://127.0.0.1:5175/auth/login');
    const count = page.__apartmentRequests.length;
    await page.waitForTimeout(11000);
    if (page.__apartmentRequests.length !== count) throw new Error('Old page kept polling');
    await page.goto('https://127.0.0.1:5175/apartment_search');
    if (!await page.getByRole('button', {name:'Start Search',exact:true}).isDisabled()) throw new Error('Mock available without DEV composition');
    const latestResponse = await page.request.get('https://127.0.0.1:5175/api/apartment-search/tasks/latest');
    const latest = await latestResponse.json();
    if (latest && !['completed','cancelled','failed','stalled'].includes(latest.state)) await page.request.post('https://127.0.0.1:5175/api/apartment-search/tasks/' + latest.task_id + '/cancel');
    return {pageExitStoppedPolling:true, absentAdapterDisablesStart:true};
  }`)
  console.log('PASS all Playwright MCP browser checks')
} catch (error) {
  results.push({ failed: String(error) })
  console.error(error)
  process.exitCode = 1
} finally {
  await writeFile(resolve(output, 'report.json'), JSON.stringify(results, null, 2))
  await client.close()
}
