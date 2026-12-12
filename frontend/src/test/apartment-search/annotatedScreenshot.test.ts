/// <reference types="chrome" />
import { annotatedScreenshot } from '../../../../browser-extension/src/annotatedScreenshot'

beforeEach(() => vi.stubGlobal('__PROBE_TAGGER__', '/* bundled tagger */'))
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
      return { result: { value: { url: 'https://example.test/', content: '[0]<button>Contact</button>' } } }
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
