import { annotatedScreenshot, type ScreenshotElements } from './annotatedScreenshot'
import { createProbeFeedback, type FeedbackSession } from './probeFeedback'
/** Opt-in proof of concept only: background page actions and screenshot. */
import { captureListingPages, collectListingsExpression, type ListingCapture, type ListingSelection } from './listingProbe'
import { inputTraceExpressions, trackProbeBrowserEvents, type InputSnapshot, type InputTracking } from './probeInputTracking'
export const PROBE_URL = 'https://www.apartments.com/'
export const PROBE_QUERY = 'Apartments in New York City with rent under $2,500 per month'
export const PROBE_BUILD = 'page-checkpoints-v17'

export type PageCapture = {
  sequence: number; phase: 'homepage-ready' | 'query-entered' | 'results-ready' | 'results-bottom' | 'page-bottom';
  nextAction: string; tabId: number; screenshot: string; elements: ScreenshotElements;
  captureStartedAt: string; capturedAt: string; documentStable: true;
}
type ClickAttempt = { method: 'native' | 'native-retry'; commandSent: boolean; observed?: boolean }
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
type ScrollState = { y: number; height: number; viewport: number; atBottom: boolean; title: string; url: string }
type SearchResult = { query: string; typedValue: string; submitted: boolean; resultsLoaded: boolean; url: string; heading: string; listingCount: number; cityScope?: 'city' | 'state-or-unclear' }
export type ProbeResult = {
  ok: true; build: string; tabId: number; screenshot: string; elements: ScreenshotElements; before: ScrollState; after: ScrollState;
  feedbackSession?: FeedbackSession;
  pageCaptures?: PageCapture[];
  search?: SearchResult;
  listingSelection?: ListingSelection; listings?: ListingCapture[];
  clickAttempts?: ClickAttempt[];
  inputTracking?: InputTracking;
  activationEvents?: { tabId: number; windowId: number; stage: string; elapsedMs: number }[];
  executionTabSelected: boolean; verdict: 'passed' | 'inconclusive' | 'failed';
} | { ok: false; stage: string; error: string; tabId?: number; build: string; diagnostics?: unknown; diagnosticsError?: string; typingAttempts?: unknown; screenshot?: string; pageCaptures?: PageCapture[]; clickCommandSent?: boolean; clickAttempts?: ClickAttempt[]; inputTracking?: InputTracking }

const documentRoot = 'document.scrollingElement || document.documentElement'
const resultsScrollRoot = `(() => {
  const listing = document.querySelector('article.placard, [data-listingid], [data-listing-id]');
  for (let node = listing?.parentElement; node && node !== document.body; node = node.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 4) return node;
  }
  return ${documentRoot};
})()`
const searchInput = `(() => {
  const candidates = Array.from(document.querySelectorAll('input[type="text"], input[type="search"], input:not([type]), textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [role="searchbox"]'));
  return candidates.find(input => {
    const box = input.getBoundingClientRect();
    const style = getComputedStyle(input);
    if (input.disabled || input.readOnly || input.getAttribute('aria-disabled') === 'true' || box.width <= 0 || box.height <= 0 || style.visibility === 'hidden' || style.display === 'none') return false;
    const label = [input.id, input.name, input.getAttribute('placeholder'), input.getAttribute('data-placeholder'), input.getAttribute('aria-label'), input.getAttribute('role')].join(' ');
    return input.id === 'quickSearchLookup' || input.matches('.smart-search-input') || /location|city|neighborhood|address|apartment|rental|search|describe/i.test(label);
  }) || null;
})()`
const prepareSearchInput = `(() => {
  const input = ${searchInput};
  if (!input || (!(input instanceof HTMLInputElement) && !(input instanceof HTMLTextAreaElement) && !['true', 'plaintext-only'].includes(input.getAttribute('contenteditable')))) return false;
  input.scrollIntoView({ block: 'center', behavior: 'instant' });
  input.focus({ preventScroll: true });
  if (typeof input.select === 'function') input.select();
  else {
    const range = document.createRange(); range.selectNodeContents(input);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  }
  return document.activeElement === input;
})()`
const readSearchInput = `(() => {
  const input = ${searchInput};
  return input && 'value' in input ? input.value : input?.textContent ?? '';
})()`
const inputTrace = inputTraceExpressions(searchInput)
const focusSearchForSubmit = `(() => {
  const input = ${searchInput};
  if (!input) return false;
  input.focus({ preventScroll: true });
  if (typeof input.setSelectionRange === 'function') input.setSelectionRange(input.value.length, input.value.length);
  else {
    const range = document.createRange(); range.selectNodeContents(input); range.collapse(false);
    const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  }
  return document.activeElement === input;
})()`
const findAiButton = `(() => {
  const input = ${searchInput};
  if (!input) return null;
  for (let parent = input.parentElement, depth = 0; parent && depth < 5; parent = parent.parentElement, depth++) {
    const button = Array.from(parent.querySelectorAll('button, a, [role="button"]')).find(element => {
      const label = [element.getAttribute('aria-label'), element.getAttribute('title'), element.textContent].join(' ');
      const box = element.getBoundingClientRect(); const style = getComputedStyle(element);
      return /\\bai\\b/i.test(label) && !element.disabled && element.getAttribute('aria-disabled') !== 'true' && box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    });
    if (!button) continue;
    button.scrollIntoView({ block: 'center', behavior: 'instant' });
    window.__homeScoutProbeAi?.controller.abort();
    const trace = { controller: new AbortController(), events: [], button };
    window.__homeScoutProbeAi = trace;
    document.addEventListener('click', event => {
      if (event.composedPath().some(node => node === button || (node instanceof Element && node.matches('button, a, [role="button"]') && /\\bai\\b/i.test([node.getAttribute('aria-label'), node.textContent].join(' ')))) && trace.events.length < 4) trace.events.push({ type: event.type, trusted: event.isTrusted });
    }, { capture: true, signal: trace.controller.signal });
    const box = button.getBoundingClientRect();
    const x = box.x + box.width / 2; const y = box.y + box.height / 2;
    const hit = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
    return { x, y, url: location.href, hitTest: !hit ? 'unavailable' : button === hit || button.contains(hit) ? 'target' : 'covered', label: (button.getAttribute('aria-label') || button.textContent).trim().slice(0, 80) };
  }
  return null;
})()`
const removeAiTrace = `(() => { window.__homeScoutProbeAi?.controller.abort(); delete window.__homeScoutProbeAi; })()`
const readAiState = `(() => ({ aiClickObserved: (window.__homeScoutProbeAi?.events.length ?? 0) > 0, url: location.href, query: ${readSearchInput} }))()`
const searchDiagnostics = `(() => {
  const describe = element => element ? {
    tag: element.tagName.toLowerCase(), id: element.id, type: element.getAttribute('type'),
    role: element.getAttribute('role'), placeholder: element.getAttribute('placeholder'),
    ariaLabel: element.getAttribute('aria-label'), editable: element.getAttribute('contenteditable'),
    name: element.getAttribute('name'), classes: String(element.className).slice(0, 160)
  } : null;
  const selected = ${searchInput};
  const all = Array.from(document.querySelectorAll('input, textarea, [contenteditable], [role="searchbox"], [role="textbox"]'));
  const controls = all.slice(0, 30).map(input => {
    const box = input.getBoundingClientRect(); const style = getComputedStyle(input);
    const label = [input.id, input.name, input.getAttribute('placeholder'), input.getAttribute('data-placeholder'), input.getAttribute('aria-label'), input.getAttribute('role')].join(' ');
    const reasons = [];
    if (input.disabled || input.getAttribute('aria-disabled') === 'true') reasons.push('disabled');
    if (input.readOnly) reasons.push('read-only');
    if (box.width <= 0 || box.height <= 0) reasons.push('no visible size');
    if (style.visibility === 'hidden' || style.display === 'none') reasons.push('hidden');
    if (!(input instanceof HTMLInputElement) && !(input instanceof HTMLTextAreaElement) && !['true', 'plaintext-only'].includes(input.getAttribute('contenteditable'))) reasons.push('not an editable input');
    if (input instanceof HTMLInputElement && !['text', 'search'].includes(input.type)) reasons.push('unsupported input type');
    if (input.id !== 'quickSearchLookup' && !input.matches('.smart-search-input') && !/location|city|neighborhood|address|apartment|rental|search|describe/i.test(label)) reasons.push('search label did not match');
    return { ...describe(input), width: box.width, height: box.height, selected: input === selected, focused: input === document.activeElement, reasons };
  });
  return {
    url: location.origin + location.pathname, title: document.title, readyState: document.readyState,
    documentHasFocus: document.hasFocus(), activeElement: describe(document.activeElement), selected: describe(selected),
    outcome: !selected ? 'no matching visible field in the top document' : document.activeElement !== selected ? 'matching field found, but it did not retain focus' : 'matching field is focused',
    controlCount: all.length, controls,
    searchFieldText: (${readSearchInput}).slice(0, 120),
    selectedTextLength: window.getSelection()?.toString().length ?? 0,
    aiClickEvents: window.__homeScoutProbeAi?.events ?? [],
    frames: Array.from(document.querySelectorAll('iframe')).slice(0, 10).map(frame => ({ id: frame.id, title: frame.title, accessibleDocument: !!frame.contentDocument })),
    openShadowHosts: Array.from(document.querySelectorAll('*')).filter(node => node.shadowRoot).slice(0, 10).map(describe)
  };
})()`
// Only the dedicated test search field's text is included; other input values are omitted.
export const backgroundProbeExpressions = { input: searchInput, prepareInput: prepareSearchInput, readInput: readSearchInput, submitFocus: focusSearchForSubmit, aiButton: findAiButton, diagnostics: searchDiagnostics }
const readSearchResults = `(() => {
  const heading = Array.from(document.querySelectorAll('h1')).map(node => node.textContent.trim()).join(' ');
  const listingCount = document.querySelectorAll('article.placard, [data-listingid], [data-listing-id]').length;
  const cityScope = /new york city|\\bnyc\\b|manhattan|brooklyn|queens|bronx|staten island/i.test(heading) || /(^|\\/)new-york-ny(\\/|$)/.test(location.pathname) ? 'city' : 'state-or-unclear';
  return { url: location.href, heading, listingCount, cityScope,
    resultsLoaded: document.readyState === 'complete' && /new york|\\bnyc\\b|manhattan|brooklyn|queens|bronx|staten island/i.test(heading) && listingCount > 0 };
})()`
export const backgroundProbeResultsExpression = readSearchResults

export async function runBackgroundProbe(api: typeof chrome, options: { search?: boolean; captureListings?: boolean; fixtureOrigin?: string } = {}): Promise<ProbeResult> {
  const scrollRoot = options.search ? resultsScrollRoot : documentRoot
  const readScroll = `(() => {
  const root = ${scrollRoot};
  return { y: root.scrollTop, height: root.scrollHeight, viewport: root.clientHeight,
    atBottom: root.scrollTop + root.clientHeight >= root.scrollHeight - 4,
    title: document.title, url: location.href };
})()`
  let stage = 'open'
  let tabId: number | undefined
  let attached = false
  let tracingAi = false
  let clickCommandSent = false
  const pageCaptures: PageCapture[] = []
  const inputTracking: InputTracking = { focusEmulationEnabled: false, checkpoints: [], pageEvents: [], browserEvents: [] }
  let stopBrowserTracking = () => {}
  let checkpoint: ((label: string) => Promise<InputSnapshot | null>) | undefined
  const clickAttempts: ClickAttempt[] = []
  const typingAttempts: { method: string; observed: string; codePoints: string[] }[] = []
  let collectDiagnostics: (() => Promise<unknown>) | undefined
  const activated: number[] = []
  const startedAt = Date.now()
  const activationEvents: { tabId: number; windowId: number; stage: string; elapsedMs: number }[] = []
  const onActivated = (info: chrome.tabs.OnActivatedInfo) => {
    activated.push(info.tabId)
    if (activationEvents.length < 100) activationEvents.push({ tabId: info.tabId, windowId: info.windowId, stage, elapsedMs: Date.now() - startedAt })
  }
  api.tabs.onActivated.addListener(onActivated)
  function record(event: string, fields: Record<string, unknown> = {}) {
    console.info(JSON.stringify({ event: `apartment.background_probe.${event}`, tab_id: tabId, ...fields }))
  }
  try {
    const sourceWindow = await api.windows.getLastFocused()
    const targetUrl = options.fixtureOrigin && /^http:\/\/127\.0\.0\.1:\d+$/.test(options.fixtureOrigin) ? options.fixtureOrigin + '/' : PROBE_URL
    const tab = await api.tabs.create({ url: targetUrl, active: false, windowId: sourceWindow.id })
    tabId = tab.id
    if (tabId === undefined) throw new Error('Chrome did not return an execution tab ID')
    if (tab.active) activated.push(tabId)
    record('opened', { active: tab.active })
    stage = 'attach'
    await api.debugger.attach({ tabId }, '1.3')
    attached = true
    record('attached')
    if (options.search) {
      stopBrowserTracking = trackProbeBrowserEvents(api, tabId, inputTracking)
      for (const domain of ['Page', 'Runtime', 'Network']) await api.debugger.sendCommand({ tabId }, `${domain}.enable`)
    }
    async function evaluate<T>(expression: string): Promise<T> {
      const response = await api.debugger.sendCommand({ tabId }, 'Runtime.evaluate', { expression, returnByValue: true, timeout: 5000 }) as {
        result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string }; lineNumber?: number; columnNumber?: number }
      }
      if (response.exceptionDetails) {
        const detail = response.exceptionDetails
        throw new Error(`Page evaluation failed: ${(detail.exception?.description || detail.text || 'unknown JavaScript exception').slice(0, 800)} (line ${detail.lineNumber ?? '?'}, column ${detail.columnNumber ?? '?'})`)
      }
      if (!response.result || response.result.value === undefined) throw new Error('Page evaluation returned no serializable value')
      return response.result.value
    }
    collectDiagnostics = () => evaluate(searchDiagnostics)
    async function capturePage(phase: PageCapture['phase'], nextAction: string) {
      const previousStage = stage
      stage = `capture_${phase}`
      const captureStartedAt = new Date().toISOString()
      const identity = () => evaluate<{ url: string; timeOrigin: number }>('({ checkpointIdentity: true, url: location.href, timeOrigin: performance.timeOrigin })')
      const before = await identity()
      const capture = await annotatedScreenshot(api, tabId!)
      const after = await identity()
      if (before.url !== after.url || before.timeOrigin !== after.timeOrigin || capture.elements.url !== after.url || capture.elements.timeOrigin !== after.timeOrigin) throw new Error('The page navigated while capturing its screenshot and element map; no next action was sent')
      const observation: PageCapture = { sequence: pageCaptures.length + 1, phase, nextAction, tabId: tabId!, ...capture, captureStartedAt, capturedAt: new Date().toISOString(), documentStable: true }
      pageCaptures.push(observation)
      record('page_capture', { sequence: observation.sequence, phase, next_action: nextAction, url: capture.elements.url })
      stage = previousStage
      return observation
    }
    const seenEvents = new Set<string>()
    let previousCheckpoint = ''
    checkpoint = async label => {
      const snapshot = await evaluate<InputSnapshot | null>(inputTrace.snapshot)
      if (!snapshot) return null
      const { events, ...fields } = snapshot
      const key = JSON.stringify({ label, ...fields })
      if (key !== previousCheckpoint) {
        previousCheckpoint = key
        if (inputTracking.checkpoints.length >= 60) inputTracking.checkpoints.splice(20, 1)
        inputTracking.checkpoints.push({ label, at: new Date().toISOString(), ...fields })
      }
      for (const event of events) {
        const eventKey = `${snapshot.timeOrigin}:${event.id}`
        if (seenEvents.has(eventKey)) continue
        seenEvents.add(eventKey)
        if (inputTracking.pageEvents.length >= 200) inputTracking.pageEvents.shift()
        inputTracking.pageEvents.push({ documentTimeOrigin: snapshot.timeOrigin, ...event })
      }
      return snapshot
    }
    stage = 'load'
    const deadline = Date.now() + 30000
    let notedContextReplacement = false
    while (true) {
      let loaded = false
      try {
        // tabs.create may briefly expose the initial blank document as complete.
        loaded = await evaluate<boolean>(`location.href !== 'about:blank' && document.readyState === 'complete' && !!document.body?.innerText.trim()`)
      } catch {
        // A navigating target can replace its execution context during this readiness check.
        if (!notedContextReplacement) { record('loading_context_replaced'); notedContextReplacement = true }
      }
      if (loaded) break
      if (Date.now() >= deadline) throw new Error('Target did not produce readable page content within 30 seconds; inspect its tab for loading or access errors')
      await pause(500)
    }
    record('loaded')
    const loadedPage = await evaluate<ScrollState>(readScroll)
    let search: SearchResult | undefined
    let listingSelection: ListingSelection | undefined
    if (options.search) {
      stage = 'search_input'
      await evaluate<boolean>(inputTrace.install)
      await checkpoint('before-focus-emulation')
      await api.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true })
      inputTracking.focusEmulationEnabled = true
      await checkpoint('after-focus-emulation')
      const inputDeadline = Date.now() + 12000
      let stableSince = Date.now(); let stableKey = ''
      while (true) {
        const snapshot = await checkpoint('waiting-widget')
        const button = snapshot?.fieldId ? await evaluate<{ x: number; y: number } | null>(findAiButton) : null
        if (button) tracingAi = true
        const key = snapshot?.fieldId && button ? `${snapshot.timeOrigin}:${snapshot.fieldId}:${Math.round(button.x)}:${Math.round(button.y)}` : ''
        if (!key || key !== stableKey) { stableKey = key; stableSince = Date.now() }
        if (key && Date.now() - stableSince >= 1000) break
        if (Date.now() >= inputDeadline) throw new Error(`Search widget did not stay ready for one second on "${loadedPage.title}"; inspect inputTracking for field replacements or readiness changes`)
        await pause(200)
      }
      await capturePage('homepage-ready', 'type-search-query')
      if (!await evaluate<boolean>(prepareSearchInput)) throw new Error('The search field could not be focused after the homepage capture')
      const readyInput = await checkpoint('before-typing')
      if (!readyInput?.documentHasFocus || !readyInput.fieldFocused) throw new Error('Background input focus was not established; no typing or synthetic click will be attempted')
      stage = 'typing'
      // These keyboard events target this tab, not the desktop keyboard or user's tab.
      await api.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
      await api.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
      for (const character of PROBE_QUERY) {
        await api.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', { type: 'keyDown', key: character, text: character, unmodifiedText: character })
        await api.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', { type: 'keyUp', key: character })
        await pause(60)
      }
      await pause(750)
      const matchesQuery = (text: string) => text.replace(/\u00a0/g, ' ') === PROBE_QUERY
      async function observeTyping(method: string) {
        const value = await evaluate<string>(readSearchInput)
        // Only this test's target field is recorded, never other page inputs.
        const attempt = { method, observed: value.slice(0, 120), codePoints: Array.from(value.slice(0, 120), character => 'U+' + character.codePointAt(0)!.toString(16).toUpperCase()) }
        typingAttempts.push(attempt)
        record('typing_observed', attempt)
        return value
      }
      let typedValue = await observeTyping('keyboard')
      let inputState = await checkpoint('after-keyboard')
      if (!matchesQuery(typedValue) || !inputState?.trustedInput || inputState.lastInputFieldId !== inputState.fieldId) {
        // Some editable widgets intercept individual keys. Retry once using Chrome's
        // native text insertion, which still targets this tab and emits input events.
        if (!await evaluate<boolean>(prepareSearchInput)) throw new Error('The search field could not be refocused for the text-insertion retry')
        await api.debugger.sendCommand({ tabId }, 'Input.insertText', { text: PROBE_QUERY })
        await pause(750)
        typedValue = await observeTyping('insertText')
        inputState = await checkpoint('after-insertText')
      }
      if (!matchesQuery(typedValue)) throw new Error('The search field did not retain the complete NYC/rent query after keyboard entry and one text-insertion retry; see typingAttempts for the actual text and character codes')
      if (!inputState?.trustedInput || inputState.lastInputFieldId !== inputState.fieldId) throw new Error('The field contains the query, but no trusted input event reached that field; inspect inputTracking instead of treating DOM text as successful typing')
      record('typed', { query: PROBE_QUERY, typed_value: typedValue })
      await capturePage('query-entered', 'click-ai-search')
      stage = 'search_submit'
      if (!await evaluate<boolean>(focusSearchForSubmit)) throw new Error('The search field could not be focused before the Ai click')
      if (!matchesQuery(await observeTyping('beforeAiClick'))) throw new Error('The search text changed before the Ai button could be clicked')
      const submitInput = await checkpoint('before-native-click')
      if (!submitInput || submitInput.lastInputFieldId !== submitInput.fieldId || !submitInput.documentHasFocus) throw new Error('The input field changed or lost background focus before submission; inspect inputTracking, no click was sent')
      // Resolve coordinates after the final text check, as the widget can reflow.
      const point = await evaluate<{ x: number; y: number; label: string; url: string; hitTest?: string } | null>(findAiButton)
      if (!point) throw new Error('No visible enabled Ai button found near the search field')
      tracingAi = true
      if (point.hitTest === 'covered') throw new Error('Another element covers the Ai button at its click position; inspect the screenshot')
      const clickStartedAt = Date.now()
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await api.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type, x: point.x, y: point.y, ...(type === 'mouseMoved' ? {} : { button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }) })
      }
      clickCommandSent = true
      const nativeAttempt: ClickAttempt = { method: 'native', commandSent: true }
      clickAttempts.push(nativeAttempt)
      record('ai_click_command_sent', { label: point.label })
      await pause(750)
      let state: { aiClickObserved: boolean; url: string; query: string } | undefined
      try {
        const observed = await evaluate<{ aiClickObserved: boolean; url: string; query: string }>(readAiState)
        state = observed; nativeAttempt.observed = observed.aiClickObserved
      }
      catch { /* Navigation may have replaced the document after a successful click. */ }
      await checkpoint('after-native-click').catch(() => null)
      const requestAlreadyStarted = inputTracking.browserEvents.some(event => event.kind === 'request' && Date.parse(String(event.at)) >= clickStartedAt)
      if (state && !state.aiClickObserved && !requestAlreadyStarted && state.url === point.url && matchesQuery(state.query)) {
        const retryPoint = await evaluate<{ x: number; y: number; hitTest?: string } | null>(findAiButton)
        if (!retryPoint || retryPoint.hitTest === 'covered') throw new Error('Native click was not received and the Ai button changed or became covered')
        await api.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true })
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await api.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type, x: retryPoint.x, y: retryPoint.y, ...(type === 'mouseMoved' ? {} : { button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }) })
        const retry: ClickAttempt = { method: 'native-retry', commandSent: true }
        clickAttempts.push(retry)
        await pause(750)
        try { retry.observed = (await evaluate<{ aiClickObserved: boolean }>(readAiState)).aiClickObserved } catch { /* Navigation is verified below. */ }
        await checkpoint('after-native-retry').catch(() => null)
        const requestAfterRetry = inputTracking.browserEvents.some(event => event.kind === 'request' && Date.parse(String(event.at)) >= clickStartedAt)
        if (retry.observed === false && !requestAfterRetry) throw new Error('Neither native click was recorded. No synthetic click was used; inspect focus, pointer events and target changes in inputTracking')
      }
      stage = 'search_results'
      const resultsDeadline = Date.now() + 30000
      while (true) {
        await checkpoint('waiting-results').catch(() => null)
        try {
          const result = await evaluate<Omit<SearchResult, 'query' | 'typedValue' | 'submitted'>>(readSearchResults)
          if (result.resultsLoaded) { search = { ...result, query: PROBE_QUERY, typedValue, submitted: true }; break }
        } catch { /* Navigation can replace the execution context while results load. */ }
        if (Date.now() >= resultsDeadline) throw new Error(clickAttempts.some(attempt => attempt.observed)
          ? 'Ai click receipt was recorded, but New York listings were not verified within 30 seconds; inspect the current text and screenshot for an AI response or other page state'
          : 'Ai click commands were sent, but New York listings were not verified within 30 seconds. This does not confirm the site received the click; inspect clickAttempts, aiClickEvents, current text and the captured screenshot')
        await pause(500)
      }
      record('search_results', { url: search.url, listing_count: search.listingCount })
      await capturePage('results-ready', 'select-listings-and-scroll-results')
      if (options.captureListings) {
        stage = 'listing_selection'
        // Select before scrolling: virtualized result pages can replace earlier cards.
        listingSelection = await evaluate<ListingSelection>(collectListingsExpression)
        record('listing_selection', { scanned: listingSelection.scanned, matching: listingSelection.matching, selected: listingSelection.candidates.length })
      }
    }
    if (!options.search) await capturePage('homepage-ready', 'scroll-page')
    const before = await evaluate<ScrollState>(readScroll)
    stage = 'scroll'
    let after = before
    let previousHeight = -1
    // Two stable bottom observations allow ordinary lazy layout to settle; no infinite crawl.
    for (let attempt = 0; attempt < 8; attempt++) {
      await api.debugger.sendCommand({ tabId }, 'Runtime.evaluate', { expression: `(() => {
        const root = ${scrollRoot};
        root.style.scrollBehavior = 'auto'; root.scrollTop = root.scrollHeight;
      })()`, timeout: 5000 })
      await pause(350)
      after = await evaluate<ScrollState>(readScroll)
      if (after.atBottom && after.height === previousHeight) break
      previousHeight = after.height
    }
    record('scrolled', { from_y: before.y, to_y: after.y, height: after.height, at_bottom: after.atBottom })
    stage = 'screenshot'
    const capture = await capturePage(options.search ? 'results-bottom' : 'page-bottom', listingSelection ? 'open-listings' : 'wait-for-feedback')
    // Capture itself can affect rendering; inspect the actual final scroll position too.
    after = await evaluate<ScrollState>(readScroll)
    let listings: ListingCapture[] | undefined
    if (listingSelection) {
      stage = 'listing_capture'
      listings = await captureListingPages(api, listingSelection.candidates, sourceWindow.id, id => activated.includes(id))
      record('listing_captures', { requested: 5, captured: listings.filter(listing => listing.status === 'captured').length, failed: listings.filter(listing => listing.status === 'failed').length })
    }
    const executionTabSelected = activated.includes(tabId) || (await api.tabs.get(tabId)).active || !!listings?.some(listing => listing.executionTabSelected || (listing.tabId !== undefined && activated.includes(listing.tabId)))
    const scrollProven = after.y > before.y && after.atBottom
    const enoughListings = !listingSelection || listings?.filter(listing => listing.status === 'captured').length === 5
    const verdict = executionTabSelected || !after.atBottom || listings?.some(listing => listing.status === 'failed') ? 'failed' : scrollProven && enoughListings ? 'passed' : 'inconclusive'
    record('captured', { base64_length: capture.screenshot.length, execution_tab_selected: executionTabSelected, verdict })
    return { ok: true, build: PROBE_BUILD, tabId, screenshot: capture.screenshot, elements: capture.elements, pageCaptures, before, after, ...(search ? { search, clickAttempts, inputTracking } : {}), ...(listingSelection ? { listingSelection, listings } : {}), activationEvents: activationEvents.filter(event => event.tabId === tabId || listings?.some(listing => listing.tabId === event.tabId)), executionTabSelected, verdict }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Background test failed'
    let diagnostics: unknown
    let diagnosticsError: string | undefined
    let screenshot: string | undefined
    if (options.search && checkpoint) await checkpoint('failure').catch(() => null)
    if (collectDiagnostics && ['search_input', 'typing', 'search_submit', 'search_results', 'listing_selection'].includes(stage)) {
      try { diagnostics = await collectDiagnostics() }
      catch (failure) { diagnosticsError = failure instanceof Error ? failure.message : 'Diagnostics unavailable' }
      if (attached && tabId !== undefined) {
        try {
          const capture = await api.debugger.sendCommand({ tabId }, 'Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }) as { data?: string }
          if (capture.data) screenshot = `data:image/png;base64,${capture.data}`
        } catch { /* Preserve the original failure if evidence capture is unavailable. */ }
      }
    }
    const failure: ProbeResult = { ok: false, stage, error: message, tabId, build: PROBE_BUILD, pageCaptures, clickCommandSent, clickAttempts, ...(options.search ? { inputTracking } : {}), ...(diagnostics !== undefined ? { diagnostics } : {}), ...(diagnosticsError ? { diagnosticsError } : {}), ...(typingAttempts.length ? { typingAttempts } : {}), ...(screenshot ? { screenshot } : {}) }
    const { screenshot: capturedImage, inputTracking: trackingDetails, pageCaptures: savedPages, ...failureLog } = failure
    console.error(JSON.stringify({ event: 'apartment.background_probe.failed', ...failureLog, screenshotCaptured: !!capturedImage, pageCapturePhases: savedPages?.map(page => page.phase), trackingCounts: trackingDetails ? { checkpoints: trackingDetails.checkpoints.length, pageEvents: trackingDetails.pageEvents.length, browserEvents: trackingDetails.browserEvents.length } : undefined }))
    return failure
  } finally {
    api.tabs.onActivated.removeListener(onActivated)
    if (attached && tabId !== undefined) {
      if (options.search) {
        try { await api.debugger.sendCommand({ tabId }, 'Runtime.evaluate', { expression: inputTrace.dispose, timeout: 5000 }) } catch { /* Navigation may have removed it. */ }
        if (inputTracking.focusEmulationEnabled) {
          try { await api.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: false }) } catch { /* Detach also clears the override. */ }
        }
      }
      stopBrowserTracking()
      if (tracingAi) {
        try { await api.debugger.sendCommand({ tabId }, 'Runtime.evaluate', { expression: removeAiTrace, timeout: 5000 }) }
        catch { /* Navigation or tab closure may already have removed the trace. */ }
      }
      try { await api.debugger.detach({ tabId }); record('detached') }
      catch { console.warn('apartment.background_probe.detach_failed', { tab_id: tabId }) }
    }
  }
}

export function registerBackgroundProbe(api: typeof chrome) {
  const feedback = createProbeFeedback(api)
  let pending: Promise<ProbeResult> | null = null
  api.action.onClicked.addListener(() => { void api.tabs.create({ url: api.runtime.getURL('background-probe.html') }) })
  api.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== api.runtime.id || sender.url?.split('?')[0] !== api.runtime.getURL('background-probe.html')) return
    const owner = sender.documentId || String(sender.tab?.id ?? sender.url)
    if (message?.kind === 'background-probe:feedback') {
      if (!['action', 'refresh', 'status', 'stop'].includes(message.operation) || typeof message.sessionId !== 'string') { respond({ ok: false, error: 'Invalid feedback request.' }); return }
      void feedback.handle(message, owner).then(respond, error => respond({ ok: false, error: String(error) }))
      return true
    }
    if (message?.kind !== 'background-probe:run') return
    pending ??= runBackgroundProbe(api, { search: message.search === true, captureListings: message.search === true, fixtureOrigin: message.fixtureOrigin }).finally(() => { pending = null })
    void pending.then(async result => {
      const feedbackSession = await feedback.start(result, owner)
      respond(result.ok && feedbackSession ? { ...result, feedbackSession } : result)
    }).catch(error => respond({ ok: false, stage: 'feedback_session', error: String(error), build: PROBE_BUILD }))
    return true
  })
}
