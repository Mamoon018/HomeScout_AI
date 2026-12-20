/// <reference types="chrome" />
import { inputTraceExpressions, trackProbeBrowserEvents, type InputTracking } from '../../../../browser-extension/src/probeInputTracking'

const expressions = inputTraceExpressions(`document.querySelector('.smart-search-input')`)
const evaluate = (source: string) => new Function(`return (${source})`)()
afterEach(() => { evaluate(expressions.dispose); document.body.replaceChildren(); vi.restoreAllMocks() })

it('distinguishes copied DOM text, untrusted input events and replacement of the actual editable node', () => {
  document.body.innerHTML = '<div class="smart-search-input" contenteditable="plaintext-only">Old text</div>'
  expect(evaluate(expressions.install)).toBe(true)
  const first = evaluate(expressions.snapshot)
  document.querySelector('.smart-search-input')!.textContent = 'New York'
  let state = evaluate(expressions.snapshot)
  expect(state).toMatchObject({ query: 'New York', trustedInput: 0, lastInputFieldId: null })
  document.querySelector('.smart-search-input')!.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'New York' }))
  state = evaluate(expressions.snapshot)
  expect(state).toMatchObject({ trustedInput: 0, untrustedInput: 1, lastInputFieldId: null })
  document.body.innerHTML = '<div class="smart-search-input" contenteditable="plaintext-only">New York</div>'
  state = evaluate(expressions.snapshot)
  expect(state.fieldId).not.toBe(first.fieldId)
  expect(state.events).toContainEqual(expect.objectContaining({ kind: 'field-replaced', previousId: first.fieldId, fieldId: state.fieldId }))
})

it('records Enter delivery and removes event listeners when tracing ends', () => {
  document.body.innerHTML = '<input class="smart-search-input">'
  evaluate(expressions.install)
  const input = document.querySelector('input')!
  input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
  expect(evaluate(expressions.snapshot).events).toContainEqual(expect.objectContaining({ kind: 'keydown', key: 'Enter', trusted: false }))
  evaluate(expressions.dispose)
  expect(evaluate(expressions.snapshot)).toBe(null)
})

it('captures scoped HTTP failures/navigation while excluding request bodies, headers and URL queries', () => {
  let listener: (source: chrome.debugger.Debuggee, method: string, params: object) => void = () => {}
  const removeListener = vi.fn()
  const api = { debugger: { onEvent: { addListener: vi.fn(handler => { listener = handler }), removeListener } } } as unknown as typeof chrome
  const tracking: InputTracking = { focusEmulationEnabled: false, checkpoints: [], pageEvents: [], browserEvents: [] }
  const stop = trackProbeBrowserEvents(api, 42, tracking)
  listener({ tabId: 99 }, 'Network.requestWillBeSent', { requestId: 'other', type: 'Fetch', request: { url: 'https://www.apartments.com/api/search' } })
  listener({ tabId: 42 }, 'Network.requestWillBeSent', { requestId: 'search', type: 'Fetch', request: { url: 'https://www.apartments.com/api/search?secret=private', method: 'POST', headers: { Authorization: 'private' }, postData: 'private' } })
  listener({ tabId: 42 }, 'Network.responseReceived', { requestId: 'search', response: { url: 'https://www.apartments.com/api/search?secret=private', status: 503 } })
  listener({ tabId: 42 }, 'Page.frameNavigated', { frame: { url: 'https://www.apartments.com/new-york-ny/?secret=private', loaderId: 'new-document' } })
  expect(tracking.browserEvents).toHaveLength(3)
  expect(tracking.browserEvents[1]).toMatchObject({ kind: 'response', status: 503 })
  expect(JSON.stringify(tracking)).not.toContain('private')
  stop()
  expect(removeListener).toHaveBeenCalledWith(listener)
})
