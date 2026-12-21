/** Real CDP capture, against a local shifting-ad fixture. No user browser, sites, or LLMs. */
import { chromium } from '../../.tmp/apartment-search-tools/node_modules/playwright/index.mjs'
import { build } from 'esbuild'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../..')
const output = resolve(root, '.playwright-mcp/capture-stability')
await mkdir(output, { recursive: true })
const tagger = (await build({ entryPoints: [resolve(root, 'frontend/scripts/screenshotTagger.ts')], bundle: true,
  write: false, format: 'iife', target: 'chrome116' })).outputFiles[0].text
const worker = (await build({ entryPoints: [resolve(root, 'browser-extension/src/annotatedScreenshot.ts')], bundle: true,
  write: false, format: 'esm', platform: 'node', define: { __PROBE_TAGGER__: JSON.stringify(tagger) } })).outputFiles[0].text
const workerPath = resolve(output, 'capture-worker.mjs')
await writeFile(workerPath, worker)
const { annotatedScreenshot, CAPTURE_ATTEMPTS } = await import(pathToFileURL(workerPath).href)
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:18px Arial;background:#faf9f1}#ad{height:80px;background:#224438;color:white;padding:16px;box-sizing:border-box}
nav{padding:24px;background:white;display:flex;gap:24px}button,input{padding:12px;font:18px Arial}main{padding:24px}
</style><div id="ad">Advertisement</div><nav><button id="rent">Rent: up to €700</button>
<button id="size">Room size: from 15 m²</button><input id="maximum" value="700"><button id="apply">Apply</button></nav>
<main><h1>Rooms in Frankfurt am Main</h1><a href="/listing.html">Room with a balcony</a></main>`

const browser = await chromium.launch({ channel: 'chromium', headless: true })
const results = []
try {
  async function scenario(name, mutate, prepare, expectedShots = mutate ? 2 : 1) {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 } })
    const page = await context.newPage()
    const activities = [], indexDifferences = []
    page.on('console', message => {
      try { const event = JSON.parse(message.text()); if (event.event === 'apartment.extension.capture_activity') activities.push(event); if (event.event === 'apartment.extension.capture_index_difference') indexDifferences.push(event) } catch { /* Local fixture diagnostics only. */ }
    })
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: html }))
    await page.goto('https://localhost/capture-stability')
    if (prepare) await prepare(page)
    const session = await context.newCDPSession(page)
    await session.send('Page.enable')
    let shots = 0, tags = 0, aligned = false
    const attempts = []
    const api = { debugger: { sendCommand: async (_target, method, params) => {
      if (method === 'Page.captureScreenshot') {
        shots++
        if (name === 'slow-capture') await new Promise(resolve => setTimeout(resolve, 180))
        if (mutate) await mutate(page, shots)
        aligned = await page.evaluate(() => {
          const target = document.querySelector('#rent').getBoundingClientRect()
          const overlays = [...document.querySelectorAll('#playwright-highlight-container [data-element-id]')]
          return overlays.some(node => {
            const rect = node.getBoundingClientRect()
            return Math.abs(rect.x - target.x) <= 0.5 && Math.abs(rect.y - target.y) <= 0.5
              && Math.abs(rect.width - target.width) <= 0.5 && Math.abs(rect.height - target.height) <= 0.5
          })
        })
      }
      const response = await session.send(method, params)
      if (name === 'helper-upgrade' && method === 'Page.createIsolatedWorld') {
        await session.send('Runtime.evaluate', { contextId: response.executionContextId, expression:
          'globalThis.oldCleanupCalls = 0; globalThis.__homeScoutScreenshotTagger = { tag() { throw new Error("old helper reused") }, async clean() { globalThis.oldCleanupCalls++ } }',
        })
      }
      if (method === 'Runtime.evaluate' && params.expression.endsWith('.tag()')) {
        tags++
        if (response.result?.value) attempts.push(response.result.value.captureId)
      }
      return response
    } } }
    let accepted, error
    const diagnostics = [], originalWarn = console.warn, originalInfo = console.info
    console.info = message => {
      try { const event = JSON.parse(message); if (event.event === 'apartment.extension.capture_activity') { activities.push(event); return } } catch { /* Preserve unrelated logs. */ }
      originalInfo(message)
    }
    console.warn = message => {
      try {
        const event = JSON.parse(message)
        if (event.event === 'apartment.extension.capture_activity') { activities.push(event); return }
        if (event.event === 'apartment.extension.capture_layout_rejected') { diagnostics.push(event); return }
      } catch { /* Preserve unrelated test warnings. */ }
      originalWarn(message)
    }
    try { accepted = await annotatedScreenshot(api, 42, { task_id: 'local-capture-task', ss_id: name }) } catch (failure) { error = failure }
    finally { console.warn = originalWarn; console.info = originalInfo }
    assert.ok(activities.some(event => event.source === 'page' && event.activity === 'index_elements' && event.status === 'started'))
    assert.ok(activities.some(event => event.source === 'page' && event.activity === 'wait_for_layout_stability' && event.status === 'started'))
    assert.ok(activities.some(event => event.source === 'worker' && event.activity === 'cleanup' && event.status === 'completed'))
    assert.ok(activities.every(event => event.task_id === 'local-capture-task' && event.ss_id === name && typeof event.duration_ms === 'number'))
    if (name === 'slow-capture') assert.ok(activities.some(event => event.activity === 'capture_screenshot' && event.status === 'completed' && event.duration_ms >= 180))
    await writeFile(resolve(output, `${name}.activities.json`), JSON.stringify(activities, null, 2))
    assert.equal(await page.locator('#playwright-highlight-container').count(), 0, 'All attempt overlays must be cleaned')
    if (name === 'continuous-movement' || name === 'overlay-misaligned' || name === 'index-never-converges') {
      assert.match(error?.message ?? '', /CAPTURE_LAYOUT_UNSTABLE/)
      assert.equal(tags, CAPTURE_ATTEMPTS)
      assert.equal(shots, 0, 'An unsettled layout must never be photographed')
    } else if (name === 'repeated-capture-shift') {
      assert.match(error?.message ?? '', /screenshot\/map pair discarded/)
      assert.equal(shots, CAPTURE_ATTEMPTS)
      assert.equal(accepted, undefined)
    } else {
      assert.ifError(error)
      assert.equal(aligned, true, 'Accepted image must have its rent badge on the real rent control')
      assert.equal(accepted.elements.captureId, attempts.at(-1), 'Image and map must come from the same accepted attempt')
      assert.equal(shots, expectedShots)
      if (expectedShots > 1) assert.notEqual(accepted.elements.captureId, attempts[0], 'The rejected capture must not be reused')
      if (name.startsWith('new-control')) assert.match(accepted.elements.content, /id=new-filter/)
      await writeFile(resolve(output, `${name}.png`), Buffer.from(accepted.screenshot.split(',')[1], 'base64'))
    }
    if (expectedShots === 1 && accepted) assert.equal(diagnostics.length, 0, 'Harmless changes must not consume retries')
    if (name === 'control-arrives-during-settling') {
      assert.equal(tags, 1, 'A converging inventory should settle within the capture attempt')
      assert(indexDifferences.some(event => event.added_count > 0), 'Must record the actual index difference')
      assert.match(accepted.elements.content, /id=late-control/)
    }
    for (const diagnostic of diagnostics) assert.notEqual(diagnostic.reason, 'UNKNOWN', 'Rejected attempts must explain the failure')
    if (name === 'control-replaced-during-capture') assert.equal(diagnostics[0].reason, 'TARGET_REPLACED')
    if (name === 'control-label-changes') assert.equal(diagnostics[0].detail, 'label')
    if (name === 'overlay-misaligned') assert.match(error.message, /ANNOTATION_MISALIGNED:element=/)
    if (name === 'continuous-movement') {
      assert.equal(diagnostics[0].reason, 'SETTLE_TIMEOUT')
      assert.equal(diagnostics[0].detail, 'TARGET_MOVED')
    }
    results.push({ name, tags, shots, accepted: !!accepted, aligned: accepted ? aligned : undefined, indexDifferences,
      diagnostics: diagnostics.map(({ reason, element_id, detail, stage, attempt }) => ({ reason, element_id, detail, stage, attempt })) })
    await context.close()
  }

  await scenario('stable')
  await scenario('control-arrives-during-settling', null, async page => page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.getElementById('playwright-highlight-container')) return
      observer.disconnect()
      setTimeout(() => {
        const button = document.createElement('button')
        button.id = 'late-control'; button.textContent = 'Late filter'
        document.body.append(button)
      }, 50)
    })
    observer.observe(document.documentElement, { childList: true, subtree: true })
  }))
  await scenario('index-never-converges', null, async page => page.evaluate(() => {
    let lastContainer
    new MutationObserver(() => {
      const container = document.getElementById('playwright-highlight-container')
      if (!container || container === lastContainer) return
      lastContainer = container
      setTimeout(() => {
        const button = document.createElement('button')
        button.textContent = 'Another filter'; document.body.append(button)
      }, 50)
    }).observe(document.documentElement, { childList: true, subtree: true })
  }))
  await scenario('slow-capture')
  await scenario('helper-upgrade')
  await scenario('unrelated-dom-updates', async page => page.evaluate(() => {
    const ad = document.getElementById('ad')
    const decoration = document.createElement('span')
    decoration.textContent = 'New decorative advertisement text'
    ad.replaceChildren(decoration)
    ad.dataset.counter = String(Date.now())
  }), null, 1)
  await scenario('cosmetic-target-attributes', async page => page.evaluate(() => {
    const target = document.getElementById('rent')
    target.dataset.animationFrame = '42'
    target.classList.toggle('pulse')
    target.style.color = 'rgb(12, 34, 56)'
    target.style.opacity = '0.95'
  }), null, 1)
  await scenario('subpixel-jitter', async page => page.evaluate(() => {
    document.getElementById('rent').style.transform = 'translateY(0.25px)'
  }), null, 1)
  await scenario('new-hidden-control', async page => page.evaluate(() => {
    const button = document.createElement('button')
    button.textContent = 'Hidden background widget'
    button.hidden = true
    document.body.appendChild(button)
  }), null, 1)
  await scenario('cosmetic-churn-during-settling', null, async page => page.evaluate(() => {
    let tick = 0
    setInterval(() => {
      const target = document.getElementById('rent')
      target.dataset.counter = String(++tick)
      target.classList.toggle('pulse')
      const span = document.createElement('span')
      span.textContent = 'Advertisement frame ' + tick
      document.getElementById('ad').replaceChildren(span)
    }, 30)
  }))
  await scenario('scroll-region-text-updates', async page => page.evaluate(() => {
    document.getElementById('clock').textContent = 'Updated clock text'
  }), async page => page.evaluate(() => {
    const region = document.createElement('section')
    region.setAttribute('role', 'region'); region.tabIndex = 0
    region.style.cssText = 'height:150px;overflow:auto'
    region.innerHTML = '<div id="clock">Original clock text</div><button>Stable region control</button><div style="height:300px"></div>'
    document.body.appendChild(region)
  }), 1)
  await scenario('ad-expands-during-settling', null, async page => page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.getElementById('playwright-highlight-container')) return
      observer.disconnect()
      setTimeout(() => { document.getElementById('ad').style.height = '300px' }, 50)
    })
    observer.observe(document.documentElement, { childList: true, subtree: true })
  }))
  await scenario('ad-expands-during-capture', async (page, shot) => {
    if (shot === 1) await page.evaluate(() => { document.getElementById('ad').style.height = '300px' })
  })
  await scenario('control-replaced-during-capture', async (page, shot) => {
    if (shot === 1) await page.evaluate(() => {
      const button = document.getElementById('rent')
      button.replaceWith(button.cloneNode(true))
    })
  })
  await scenario('control-moves-and-returns', async (page, shot) => {
    if (shot === 1) await page.evaluate(async () => {
      document.getElementById('ad').style.height = '300px'
      await new Promise(resolve => setTimeout(resolve, 80))
      document.getElementById('ad').style.height = '80px'
    })
  })
  await scenario('new-control-during-capture', async (page, shot) => {
    if (shot === 1) await page.evaluate(() => {
      const button = document.createElement('button')
      button.id = 'new-filter'; button.textContent = 'New filter'
      button.style.cssText = 'position:fixed;right:20px;bottom:20px'
      document.body.appendChild(button)
    })
  })
  await scenario('new-control-becomes-visible', async (page, shot) => {
    if (shot === 1) await page.evaluate(() => { document.getElementById('new-filter').style.display = 'block' })
  }, async page => page.evaluate(() => {
    const button = document.createElement('button')
    button.id = 'new-filter'; button.textContent = 'New filter'
    button.style.cssText = 'display:none;position:fixed;right:20px;bottom:20px'
    document.body.appendChild(button)
  }))
  await scenario('control-label-changes', async (page, shot) => {
    if (shot === 1) await page.evaluate(() => { document.getElementById('apply').textContent = 'Confirm price' })
  }, async page => page.evaluate(() => { document.getElementById('apply').style.width = '180px' }))
  await scenario('overlay-misaligned', null, async page => page.addStyleTag({ content:
    '#playwright-highlight-container { transform: translateY(60px) !important; }',
  }))
  await scenario('repeated-capture-shift', async (page, shot) => page.evaluate(shot => {
    document.getElementById('ad').style.height = `${shot % 2 ? 300 : 80}px`
  }, shot))
  await scenario('continuous-movement', null, async page => page.evaluate(() => {
    let position = 0
    setInterval(() => { document.getElementById('ad').style.height = `${80 + ++position % 120}px` }, 40)
  }))
  await writeFile(resolve(output, 'result.json'), JSON.stringify({ ok: true, results, liveLlmCalls: false }, null, 2))
  console.log(JSON.stringify({ ok: true, results, liveLlmCalls: false }))
} finally { await browser.close() }
