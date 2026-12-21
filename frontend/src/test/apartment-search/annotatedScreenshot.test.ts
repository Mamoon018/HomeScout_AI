/// <reference types="chrome" />
import { annotatedScreenshot, CAPTURE_ATTEMPTS } from '../../../../browser-extension/src/annotatedScreenshot'

beforeEach(() => { vi.stubGlobal('__PROBE_TAGGER__', '/* bundled tagger */'); vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {}) })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

function fixture(fail?: 'tag' | 'capture' | 'clean') {
  const sendCommand = vi.fn(async (_target, method, params) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 }
    if (method === 'Page.captureScreenshot') {
      if (fail === 'capture') throw new Error('Screenshot unavailable')
      return { data: 'cG5n' }
    }
    if (params.expression.endsWith('.tag()')) {
      if (fail === 'tag') return { exceptionDetails: { text: 'Tagging failed' } }
      return { result: { value: { captureId: 'original', url: 'https://example.test/', content: '[0]<button>Contact</button>' } } }
    }
    if (params.expression.endsWith('?.clean()') && fail === 'clean') throw new Error('Context removed')
    return { result: { value: true } }
  })
  return { api: { debugger: { sendCommand } } as unknown as typeof chrome, sendCommand }
}

it('returns matching image and element data, using an isolated context and cleaning after capture', async () => {
  const { api, sendCommand } = fixture()
  expect(await annotatedScreenshot(api, 42)).toMatchObject({ screenshot: 'data:image/png;base64,cG5n', elements: { content: '[0]<button>Contact</button>' } })
  const calls = sendCommand.mock.calls
  expect(calls.filter(([, method]) => method === 'Runtime.evaluate').every(([, , params]) => params.contextId === 7 && params.awaitPromise)).toBe(true)
  expect(calls.at(-1)?.[2].expression).toContain('?.clean()')
  expect(calls.every(([target]) => target.tabId === 42)).toBe(true)
  const steps = calls.map(([, method, params]) => method === 'Runtime.evaluate' && params.expression.includes('.validateCapture(') ? 'validate' : method)
  const image = steps.indexOf('Page.captureScreenshot')
  expect(steps.slice(image - 1, image + 2)).toEqual(['validate', 'Page.captureScreenshot', 'validate'])
})

it.each(['tag', 'capture'] as const)('cleans up after %s fails and propagates the original error', async fail => {
  const { api, sendCommand } = fixture(fail)
  await expect(annotatedScreenshot(api, 42)).rejects.toThrow(fail === 'tag' ? 'Tagging failed' : 'Screenshot unavailable')
  expect(sendCommand.mock.calls.at(-1)?.[2].expression).toContain('?.clean()')
  if (fail === 'tag') expect(sendCommand.mock.calls.some(([, method]) => method === 'Page.captureScreenshot')).toBe(false)
})

it('reports cleanup failure instead of claiming a complete capture', async () => {
  await expect(annotatedScreenshot(fixture('clean').api, 42)).rejects.toThrow('Annotation cleanup failed')
})

it('identifies an unfinished screenshot command before it resolves, with capture correlation and elapsed time', async () => {
  const { api, sendCommand } = fixture()
  const original = sendCommand.getMockImplementation()!
  let release!: (value: { data: string }) => void
  const paused = new Promise<{ data: string }>(resolve => { release = resolve })
  sendCommand.mockImplementation(async (...args) => args[1] === 'Page.captureScreenshot' ? paused : original(...args))
  const trace = { task_id: 'task-fixture', ss_id: 'capture-fixture' }
  const work = annotatedScreenshot(api, 42, trace)
  const events = () => vi.mocked(console.info).mock.calls.map(([message]) => JSON.parse(message))
  await vi.waitFor(() => expect(events().some(event => event.activity === 'capture_screenshot' && event.status === 'started')).toBe(true))
  expect(events().some(event => event.activity === 'capture_screenshot' && event.status === 'completed')).toBe(false)
  release({ data: 'PRIVATE-SCREENSHOT' })
  await work
  expect(events().find(event => event.activity === 'capture_screenshot' && event.status === 'completed')).toMatchObject({ ...trace, tab_id: 42, attempt: 1, duration_ms: expect.any(Number) })
  expect(JSON.stringify(events())).not.toContain('PRIVATE-SCREENSHOT')
})

it('logs activity failure without exposing a raw error and retains the original exception', async () => {
  const { api, sendCommand } = fixture()
  const original = sendCommand.getMockImplementation()!
  const failure = new Error('PRIVATE-PAGE-CONTENT')
  sendCommand.mockImplementation(async (...args) => { if (args[1] === 'Page.captureScreenshot') throw failure; return original(...args) })
  await expect(annotatedScreenshot(api, 42)).rejects.toBe(failure)
  const events = vi.mocked(console.warn).mock.calls.map(([message]) => JSON.parse(message))
  expect(events.find(event => event.activity === 'capture_screenshot')).toMatchObject({ status: 'failed', error_class: 'Error', attempt: 1 })
  expect(JSON.stringify(events)).not.toContain('PRIVATE-PAGE-CONTENT')
})

it('discards the shifted image and map together and returns only a fresh accepted pair', async () => {
  const { api, sendCommand } = fixture()
  const original = sendCommand.getMockImplementation()!
  let captures = 0, shots = 0
  sendCommand.mockImplementation(async (...args) => {
    const [, method, params] = args
    if (method === 'Runtime.evaluate' && params.expression.endsWith('.tag()')) {
      captures++
      return { result: { value: { captureId: `capture-${captures}`, url: 'https://example.test/', content: `[${captures}]<button>Apply</button>` } } }
    }
    if (method === 'Page.captureScreenshot') { shots++; return { data: `image-${shots}` } }
    if (method === 'Runtime.evaluate' && params.expression.includes('.validateCapture(') && captures === 1 && shots === 1) {
      return { exceptionDetails: { text: 'CAPTURE_LAYOUT_UNSTABLE:TARGET_MOVED:element=17:detail=y' } }
    }
    return original(...args)
  })
  expect(await annotatedScreenshot(api, 42)).toMatchObject({ screenshot: 'data:image/png;base64,image-2',
    elements: { captureId: 'capture-2', content: '[2]<button>Apply</button>' } })
  expect(sendCommand.mock.calls.filter(([, , params]) => params?.expression?.endsWith('?.clean()'))).toHaveLength(2)
})

it('retries instability detected before taking the image', async () => {
  const { api, sendCommand } = fixture()
  const original = sendCommand.getMockImplementation()!
  let checks = 0
  sendCommand.mockImplementation(async (...args) => {
    if (args[1] === 'Runtime.evaluate' && args[2].expression.includes('.validateCapture(') && ++checks === 1) {
      return { exceptionDetails: { text: 'CAPTURE_LAYOUT_UNSTABLE:TARGET_REPLACED:element=12' } }
    }
    return original(...args)
  })
  await annotatedScreenshot(api, 42)
  expect(sendCommand.mock.calls.filter(([, method]) => method === 'Page.captureScreenshot')).toHaveLength(1)
  expect(sendCommand.mock.calls.filter(([, , params]) => params?.expression?.endsWith('.tag()'))).toHaveLength(2)
})

it('stops after the bounded retry limit and never returns an unstable capture', async () => {
  const { api, sendCommand } = fixture()
  const original = sendCommand.getMockImplementation()!
  sendCommand.mockImplementation(async (...args) => args[1] === 'Runtime.evaluate' && args[2].expression.includes('.validateCapture(')
    ? { exceptionDetails: { text: 'CAPTURE_LAYOUT_UNSTABLE:TARGET_MOVED:element=17:detail=y' } }
    : original(...args))
  await expect(annotatedScreenshot(api, 42)).rejects.toThrow(`layout did not settle after ${CAPTURE_ATTEMPTS} attempts`)
  expect(sendCommand.mock.calls.filter(([, , params]) => params?.expression?.endsWith('.tag()'))).toHaveLength(CAPTURE_ATTEMPTS)
  expect(sendCommand.mock.calls.filter(([, , params]) => params?.expression?.endsWith('?.clean()'))).toHaveLength(CAPTURE_ATTEMPTS)
  expect(sendCommand.mock.calls.some(([, method]) => method === 'Page.captureScreenshot')).toBe(false)
})

it('logs the exact reason, target and capture stage, and retains them after retries are exhausted', async () => {
  const { api, sendCommand } = fixture()
  const original = sendCommand.getMockImplementation()!
  sendCommand.mockImplementation(async (...args) => args[1] === 'Runtime.evaluate' && args[2].expression.includes('.validateCapture(')
    ? { exceptionDetails: { text: 'CAPTURE_LAYOUT_UNSTABLE:TARGET_MOVED:element=17:detail=y' } }
    : original(...args))
  const trace = { task_id: 'task-fixture', ss_id: 'capture-fixture' }
  await expect(annotatedScreenshot(api, 42, trace)).rejects.toThrow('CAPTURE_LAYOUT_UNSTABLE:TARGET_MOVED:element=17:detail=y')
  const logs = vi.mocked(console.warn).mock.calls.map(([message]) => JSON.parse(message as string))
    .filter(event => event.event === 'apartment.extension.capture_layout_rejected')
  expect(logs).toHaveLength(CAPTURE_ATTEMPTS)
  expect(logs[0]).toMatchObject({ event: 'apartment.extension.capture_layout_rejected', reason: 'TARGET_MOVED',
    element_id: 17, detail: 'y', tab_id: 42, stage: 'before_screenshot', attempt: 1, ...trace })
  expect(logs.at(-1)).toMatchObject({ attempt: CAPTURE_ATTEMPTS, reason: 'TARGET_MOVED' })
  expect(logs[0]).not.toHaveProperty('url')
  expect(logs[0]).not.toHaveProperty('text')
})

it('fails closed if the capture validator is missing or returns an invalid result', async () => {
  const { api, sendCommand } = fixture()
  const original = sendCommand.getMockImplementation()!
  sendCommand.mockImplementation(async (...args) => args[1] === 'Runtime.evaluate' && args[2].expression.includes('.validateCapture(')
    ? { result: { value: false } }
    : original(...args))
  await expect(annotatedScreenshot(api, 42)).rejects.toThrow('Capture validation failed')
  expect(sendCommand.mock.calls.some(([, method]) => method === 'Page.captureScreenshot')).toBe(false)
})
