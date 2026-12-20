beforeEach(() => { vi.stubGlobal('__PROBE_TAGGER__', '') })
/// <reference types="chrome" />
import { backgroundProbeExpressions, PROBE_QUERY, PROBE_URL, runBackgroundProbe } from '../../../../browser-extension/src/backgroundProbe'

function fixture(scrollable = true, captureFails = false, searchControl: 'ready' | 'missing' | 'wrong-value' | 'recoverable' | 'nbsp' | 'no-results' | 'lost-click' | 'lost-first-click' | 'untrusted' = 'ready') {
  let y = 0
  let typed = ''
  let submitted = false
  let nativeClicks = 0
  let captureCount = 0
  const pageUrl = () => submitted && searchControl !== 'no-results' ? PROBE_URL + 'new-york-ny/' : PROBE_URL
  const api = {
    windows: { getLastFocused: vi.fn(async () => ({ id: 8 })) },
    tabs: { create: vi.fn(async () => ({ id: 42, active: false })), get: vi.fn(async () => ({ status: 'complete', active: false })),
      onActivated: { addListener: vi.fn(), removeListener: vi.fn() } },
    debugger: { attach: vi.fn(async () => {}), detach: vi.fn(async () => {}), sendCommand: vi.fn(async (_target, method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 }
      if (params?.contextId === 7) return { result: { value: params.expression.endsWith('.tag()') ? { url: pageUrl(), timeOrigin: 1, captureId: `capture-${++captureCount}`, content: `[0]<input>${typed}</input>` } : true } }
      if (method === 'Input.dispatchKeyEvent') {
        if (params.key === 'Enter' && params.type === 'keyDown' && params.text === '\r') { submitted = true; y = 0; return {} }
        if (params.key === 'Backspace' && params.type === 'keyDown') typed = ''
        if (params.type === 'keyDown' && params.text && searchControl !== 'recoverable') typed += params.text
        return {}
      }
      if (method === 'Input.insertText') { typed = params.text; return {} }
      if (method === 'Input.dispatchMouseEvent') { if (params.type === 'mouseReleased') { nativeClicks++; if (searchControl !== 'lost-click' && (searchControl !== 'lost-first-click' || nativeClicks > 1)) { submitted = true; y = 0 } }; return {} }
      if (method === 'Page.captureScreenshot') {
        if (captureFails) throw new Error('capture failed')
        return { data: 'cG5n' }
      }
      if (method === 'Emulation.setFocusEmulationEnabled' || method.endsWith('.enable')) return {}
      if (params.expression.includes('checkpointIdentity:')) return { result: { value: { url: pageUrl(), timeOrigin: 1 } } }
      if (params.expression.includes('window.__homeScoutInputTrace?.snapshot()')) return { result: { value: { timeOrigin: 1, url: PROBE_URL, fieldId: searchControl === 'missing' ? null : 1, query: typed, fieldFocused: true, documentHasFocus: true, trustedInput: typed && searchControl !== 'untrusted' ? 1 : 0, lastInputFieldId: typed && searchControl !== 'untrusted' ? 1 : null, events: [] } } }
      if (params.expression.includes('window.__homeScoutInputTrace?.dispose()')) return { result: { value: true } }
      if (params.expression.startsWith("location.href !== 'about:blank'")) return { result: { value: true } }
      if (params.expression.includes('button.scrollIntoView(')) return { result: { value: { x: 300, y: 144, label: 'Ai', url: PROBE_URL, hitTest: 'target' } } }
      if (params.expression.includes('aiClickObserved:')) return { result: { value: { aiClickObserved: submitted, url: PROBE_URL, query: typed } } }
      if (params.expression.includes('trace.button.click()')) { submitted = true; return { result: { value: { sent: true, observed: true } } } }
      if (params.expression.includes('controlCount: all.length')) return { result: { value: { outcome: 'no matching visible field in the top document', controls: [] } } }
      if (params.expression.includes('input.focus(')) return { result: { value: searchControl !== 'missing' } }
      if (params.expression.includes("'value' in input")) return { result: { value: searchControl === 'wrong-value' ? '' : searchControl === 'nbsp' ? typed.replace(/ /g, '\u00a0') : typed } }
      if (params.expression.includes('const heading =')) return { result: { value: {
        url: PROBE_URL + 'new-york-ny/', heading: 'Apartments for Rent in New York NY', listingCount: 20, resultsLoaded: submitted && searchControl !== 'no-results',
      } } }
      if (params.expression.includes('return { y:')) return { result: { value: {
        y, height: scrollable ? 4000 : 1000, viewport: 1000, atBottom: !scrollable || y === 3000, title: 'Target', url: PROBE_URL,
      } } }
      y = scrollable ? 3000 : 0
      return { result: {} }
    }) },
  }
  return api as unknown as typeof chrome
}
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

it('opens an inactive target, scrolls and captures through that tab without activation commands', async () => {
  const api = fixture()
  const pending = runBackgroundProbe(api)
  await vi.runAllTimersAsync()
  const result = await pending
  expect(result).toMatchObject({ ok: true, verdict: 'passed', executionTabSelected: false, after: { y: 3000, atBottom: true } })
  expect(api.tabs.create).toHaveBeenCalledWith({ url: PROBE_URL, active: false, windowId: 8 })
  expect(api.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 42 }, 'Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.some(([, method]) => method.includes('bringToFront'))).toBe(false)
  expect(api.debugger.detach).toHaveBeenCalledWith({ tabId: 42 })
  expect(result.ok && result.pageCaptures?.map(page => page.phase)).toEqual(['homepage-ready', 'page-bottom'])
})

it('types New York apartments and clicks Ai through tab-scoped commands without pressing Enter', async () => {
  const api = fixture()
  const pending = runBackgroundProbe(api, { search: true })
  await vi.runAllTimersAsync()
  const result = await pending
  expect(result).toMatchObject({ ok: true, verdict: 'passed', search: {
    query: PROBE_QUERY, typedValue: PROBE_QUERY, submitted: true, resultsLoaded: true, listingCount: 20,
  } })
  const calls = vi.mocked(api.debugger.sendCommand).mock.calls
  expect(calls.filter(([, method, params]) => method === 'Input.dispatchKeyEvent' && (params as { text?: string }).text).map(([, , params]) => (params as { text: string }).text).join('')).toBe(PROBE_QUERY)
  const enterCalls = calls.filter(([, method, params]) => method === 'Input.dispatchKeyEvent' && (params as { key?: string }).key === 'Enter')
  expect(enterCalls).toEqual([])
  expect(calls.filter(([, method]) => method === 'Input.dispatchMouseEvent').map(([, , params]) => (params as { type: string }).type)).toEqual(['mouseMoved', 'mousePressed', 'mouseReleased'])
  const captures = calls.flatMap(([, method], index) => method === 'Page.captureScreenshot' ? [index] : [])
  expect(captures).toHaveLength(4)
  expect(captures[0]).toBeLessThan(calls.findIndex(([, method]) => method === 'Input.dispatchKeyEvent'))
  expect(captures[1]).toBeLessThan(calls.findIndex(([, method]) => method === 'Input.dispatchMouseEvent'))
  expect(captures[2]).toBeLessThan(calls.findIndex(([, method, params]) => method === 'Runtime.evaluate' && (params as { expression?: string } | undefined)?.expression?.includes('root.scrollTop = root.scrollHeight')))
  expect(calls.every(([target]) => target.tabId === 42)).toBe(true)
  expect(result.ok && result.pageCaptures?.map(page => page.phase)).toEqual(['homepage-ready', 'query-entered', 'results-ready', 'results-bottom'])
  if (result.ok) {
    expect(result.pageCaptures?.[0].elements.content).not.toContain(PROBE_QUERY)
    expect(result.pageCaptures?.[1].elements.content).toContain(PROBE_QUERY)
    expect(result.pageCaptures?.[2].elements.url).toContain('new-york-ny')
    expect(result.elements.captureId).toBe(result.pageCaptures?.at(-1)?.elements.captureId)
  }
})

it('preserves earlier screenshot/map pairs if the next capture fails and does not submit search', async () => {
  const api = fixture()
  const original = vi.mocked(api.debugger.sendCommand).getMockImplementation()!
  let captures = 0
  vi.mocked(api.debugger.sendCommand).mockImplementation(async (...args) => {
    if (args[1] === 'Page.captureScreenshot' && ++captures === 2) throw new Error('Second capture unavailable')
    return original(...args)
  })
  const pending = runBackgroundProbe(api, { search: true })
  await vi.runAllTimersAsync()
  const result = await pending
  expect(result).toMatchObject({ ok: false, stage: 'capture_query-entered', error: 'Second capture unavailable', pageCaptures: [{ phase: 'homepage-ready', screenshot: 'data:image/png;base64,cG5n', elements: { timeOrigin: 1 } }] })
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.some(([, method]) => method === 'Input.dispatchMouseEvent')).toBe(false)
  expect(api.debugger.detach).toHaveBeenCalledOnce()
})

it('does not act when navigation makes the screenshot/map pair inconsistent', async () => {
  const api = fixture()
  const original = vi.mocked(api.debugger.sendCommand).getMockImplementation()!
  let identities = 0
  vi.mocked(api.debugger.sendCommand).mockImplementation(async (...args) => {
    if ((args[2] as { expression?: string })?.expression?.includes('checkpointIdentity:')) return { result: { value: { url: PROBE_URL, timeOrigin: ++identities } } }
    return original(...args)
  })
  const pending = runBackgroundProbe(api, { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: false, stage: 'capture_homepage-ready', error: expect.stringContaining('navigated while capturing'), pageCaptures: [] })
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.some(([, method]) => method.startsWith('Input.'))).toBe(false)
  expect(api.debugger.detach).toHaveBeenCalledOnce()
})

it.each(['missing', 'wrong-value'] as const)('does not click or claim search success when the input is %s', async state => {
  const api = fixture(true, false, state)
  const pending = runBackgroundProbe(api, { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: false, stage: state === 'missing' ? 'search_input' : 'typing' })
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.some(([, method]) => method === 'Input.dispatchMouseEvent')).toBe(false)
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.some(([, , params]) => (params as { key?: string } | undefined)?.key === 'Enter')).toBe(false)
  expect(api.debugger.detach).toHaveBeenCalledOnce()
})
it('does not claim scrolling was proven when the loaded page cannot scroll', async () => {
  const pending = runBackgroundProbe(fixture(false))
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: true, verdict: 'inconclusive', before: { y: 0 }, after: { y: 0 } })
})
it('detaches on capture failure and returns a named failure stage', async () => {
  const api = fixture(true, true)
  const pending = runBackgroundProbe(api)
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: false, stage: 'capture_homepage-ready', error: 'capture failed' })
  expect(api.debugger.detach).toHaveBeenCalledOnce()
})

it('returns diagnostic evidence with a build marker after field detection times out', async () => {
  const pending = runBackgroundProbe(fixture(true, false, 'missing'), { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: false, stage: 'search_input', build: 'page-checkpoints-v17', diagnostics: {
    outcome: 'no matching visible field in the top document', controls: [],
  } })
})

it('retries intercepted keyboard entry once using tab-scoped native text insertion', async () => {
  const api = fixture(true, false, 'recoverable')
  const pending = runBackgroundProbe(api, { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: true, search: { typedValue: PROBE_QUERY, resultsLoaded: true } })
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.filter(([, method]) => method === 'Input.insertText')).toEqual([[{ tabId: 42 }, 'Input.insertText', { text: PROBE_QUERY }]])
})

it('retries native input once when the first click is lost, without synthesizing DOM clicks', async () => {
  const pending = runBackgroundProbe(fixture(true, false, 'lost-first-click'), { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: true, search: { resultsLoaded: true }, clickAttempts: [
    { method: 'native', observed: false }, { method: 'native-retry', commandSent: true, observed: true },
  ] })
})

it('fails explicitly when neither native click arrives instead of treating a synthetic click as success', async () => {
  const pending = runBackgroundProbe(fixture(true, false, 'lost-click'), { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: false, stage: 'search_submit', error: expect.stringContaining('Neither native click was recorded') })
})

it('does not accept text in the DOM without a trusted input event on that field', async () => {
  const api = fixture(true, false, 'untrusted')
  const pending = runBackgroundProbe(api, { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: false, stage: 'typing', error: expect.stringContaining('no trusted input event') })
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.some(([, method]) => method === 'Input.dispatchMouseEvent')).toBe(false)
  expect(api.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 42 }, 'Emulation.setFocusEmulationEnabled', { enabled: false })
})

it('does not repeat a native click that the page received', async () => {
  const api = fixture()
  const pending = runBackgroundProbe(api, { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: true, clickAttempts: [{ method: 'native', observed: true }] })
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.some(([, , params]) => (params as { expression?: string })?.expression?.includes('trace.button.click()'))).toBe(false)
})

it('accepts a contenteditable nonbreaking space without retrying a correct visible query', async () => {
  const api = fixture(true, false, 'nbsp')
  const pending = runBackgroundProbe(api, { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: true, search: { typedValue: PROBE_QUERY.replace(/ /g, '\u00a0') } })
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.some(([, method]) => method === 'Input.insertText')).toBe(false)
})

it('captures visual evidence and distinguishes a received click from unverified listing results', async () => {
  const pending = runBackgroundProbe(fixture(true, false, 'no-results'), { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: false, stage: 'search_results', clickCommandSent: true, screenshot: 'data:image/png;base64,cG5n', error: expect.stringContaining('Ai click receipt was recorded') })
  expect(vi.mocked(console.error).mock.calls.flat().join('')).not.toContain('data:image')
})

it('reports actual text and character codes when both typing attempts fail and never clicks', async () => {
  const api = fixture(true, false, 'wrong-value')
  const pending = runBackgroundProbe(api, { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: false, stage: 'typing', typingAttempts: [
    { method: 'keyboard', observed: '', codePoints: [] }, { method: 'insertText', observed: '', codePoints: [] },
  ] })
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.some(([, method]) => method === 'Input.dispatchMouseEvent')).toBe(false)
})

it('preserves the original JavaScript exception when page evaluation fails', async () => {
  const api = fixture()
  const original = vi.mocked(api.debugger.sendCommand).getMockImplementation()!
  vi.mocked(api.debugger.sendCommand).mockImplementation(async (...args) => {
    if (args[1] === 'Runtime.evaluate' && (args[2] as { expression: string }).expression.includes('input.focus(')) {
      return { exceptionDetails: { text: 'Uncaught', exception: { description: 'TypeError: focus is not a function' }, lineNumber: 12, columnNumber: 3 } }
    }
    return original(...args)
  })
  const pending = runBackgroundProbe(api, { search: true })
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: false, stage: 'search_input', error: expect.stringContaining('TypeError: focus is not a function') })
  expect(api.debugger.detach).toHaveBeenCalledOnce()
})

describe('Apartments.com AI hub DOM regression', () => {
  const originalScroll = HTMLElement.prototype.scrollIntoView
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, writable: true, value: vi.fn() })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const hidden = this.closest('[hidden]') !== null
      return { x: 100, y: 120, width: hidden ? 0 : 400, height: hidden ? 0 : 48, top: 120, left: 100, bottom: 168, right: 500, toJSON: () => ({}) }
    })
  })
  afterEach(() => {
    document.body.innerHTML = ''
    if (originalScroll) HTMLElement.prototype.scrollIntoView = originalScroll
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  })
  const evaluate = (expression: string) => new Function(`return (${expression})`)()

  it.each(['input', 'textarea', 'contenteditable'] as const)('finds and focuses a visible AI %s with the observed apartments placeholder', kind => {
    const field = kind === 'input'
      ? '<input id="ai-query" placeholder="Apartments with a gym in Dallas" value="Old query">'
      : kind === 'textarea'
        ? '<textarea id="ai-query" placeholder="Apartments with a gym in Dallas">Old query</textarea>'
        : '<div id="ai-query" role="searchbox" contenteditable="true" tabindex="0" data-placeholder="Apartments with a gym in Dallas">Old query</div>'
    document.body.innerHTML = `<input id="quickSearchLookup" hidden><form>${field}<button type="submit">✧ Ai</button></form>`
    expect(evaluate(backgroundProbeExpressions.input)?.id).toBe('ai-query')
    expect(evaluate(backgroundProbeExpressions.prepareInput)).toBe(true)
    expect(document.activeElement?.id).toBe('ai-query')
    expect(evaluate(backgroundProbeExpressions.readInput)).toBe('Old query')
  })

  it('does not select an unrelated email field or invisible search control', () => {
    document.body.innerHTML = '<input type="email" placeholder="Apartments newsletter"><textarea placeholder="Search apartments" hidden></textarea>'
    expect(evaluate(backgroundProbeExpressions.input)).toBe(null)
    expect(evaluate(backgroundProbeExpressions.prepareInput)).toBe(false)
  })

  it('finds the nearby Ai button and records an actual click separately from a command', () => {
    document.body.innerHTML = '<form><div class="smart-search-input" contenteditable="plaintext-only"></div><button type="button">✧ Ai</button><button type="button">Search</button></form>'
    expect(evaluate(backgroundProbeExpressions.aiButton)).toMatchObject({ x: 300, y: 144, label: '✧ Ai' })
    expect(evaluate(backgroundProbeExpressions.diagnostics).aiClickEvents).toEqual([])
    document.querySelector('button')!.click()
    expect(evaluate(backgroundProbeExpressions.diagnostics).aiClickEvents).toEqual([{ type: 'click', trusted: false }])
  })

  it('recognizes the reported plaintext-only smart-search div without a placeholder, id, or role', () => {
    document.body.innerHTML = '<div class="smart-search-input" contenteditable="plaintext-only">New York</div>'
    const field = document.querySelector('.smart-search-input')
    expect(evaluate(backgroundProbeExpressions.input)).toBe(field)
    expect(evaluate(backgroundProbeExpressions.readInput)).toBe('New York')
    expect(evaluate(backgroundProbeExpressions.diagnostics).controls[0].reasons).toEqual([])
    // jsdom requires tabindex for contenteditable focus; Chrome coverage uses the unmodified markup.
    field!.setAttribute('tabindex', '0')
    expect(evaluate(backgroundProbeExpressions.prepareInput)).toBe(true)
    expect(window.getSelection()?.toString()).toBe('New York')
  })

  it('explains rejected controls and focus failure without including entered values', () => {
    document.body.innerHTML = '<input id="quickSearchLookup" hidden><input id="query" placeholder="Search apartments" value="private entered text"><div id="widget"></div>'
    document.querySelector('#widget')!.attachShadow({ mode: 'open' }).innerHTML = '<input placeholder="Search">'
    const report = evaluate(backgroundProbeExpressions.diagnostics)
    expect(report.outcome).toBe('matching field found, but it did not retain focus')
    expect(report.controls[0].reasons).toContain('no visible size')
    expect(report.selected.id).toBe('query')
    expect(report.openShadowHosts[0].id).toBe('widget')
    expect(JSON.stringify(report.controls)).not.toContain('private entered text')
  })

  it.each(['input', 'plaintext-only'])('preserves %s text and collapses the selection before Enter', kind => {
    document.body.innerHTML = kind === 'input'
      ? '<input id="quickSearchLookup" value="New York">'
      : '<div class="smart-search-input" contenteditable="plaintext-only" tabindex="0">New York</div>'
    expect(evaluate(backgroundProbeExpressions.prepareInput)).toBe(true)
    expect(evaluate(backgroundProbeExpressions.submitFocus)).toBe(true)
    expect(evaluate(backgroundProbeExpressions.readInput)).toBe('New York')
    const field = evaluate(backgroundProbeExpressions.input)
    if (kind === 'input') expect([field.selectionStart, field.selectionEnd]).toEqual([8, 8])
    else expect(window.getSelection()?.isCollapsed).toBe(true)
  })
})

