/// <reference types="chrome" />
import { createProbeFeedback, FEEDBACK_WAIT_MS, parseFeedback } from '../../../../browser-extension/src/probeFeedback'
import type { ProbeResult } from '../../../../browser-extension/src/backgroundProbe'

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('__PROBE_TAGGER__', '') })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it.each([
  { action: 'type', element_id: 17, value: 'laptop' },
  { action: 'type', element_id: 0, value: '' },
  { action: 'click', element_id: 2 },
  { action: 'select', element_id: 2, value: 'Studio' },
  { action: 'press', element_id: 2, key: 'Enter' },
  { action: 'scroll', direction: 'down', pixels: 500 },
])('validates reusable feedback: %j', command => expect(parseFeedback(JSON.stringify(command))).toEqual(command))

it.each(['{', '[]', 'null', '{"action":"execute","value":"alert(1)"}', '{"action":"type","element_id":-1,"value":"x"}', '{"action":"type","element_id":1}', '{"action":"click","element_id":1,"script":"x"}', '{"action":"scroll","direction":"left","pixels":100}', '{"action":"scroll","direction":"down","pixels":5001}', '{"action":"press","element_id":1,"key":"F12"}'])('rejects invalid feedback %s', command => expect(() => parseFeedback(command)).toThrow())

function fixture() {
  const store: Record<string, unknown> = {}
  const listeners: ((alarm: { name: string }) => void)[] = []
  let captures = 0
  const api = {
    storage: { session: {
      get: vi.fn(async (key: string | null) => structuredClone(key === null ? store : { [key]: store[key] })),
      set: vi.fn(async (items: Record<string, unknown>) => Object.assign(store, structuredClone(items))),
      remove: vi.fn(async (key: string) => { delete store[key] }),
    } },
    alarms: { create: vi.fn(async () => {}), clear: vi.fn(async () => true), onAlarm: { addListener: vi.fn(listener => listeners.push(listener)) } },
    debugger: {
      attach: vi.fn(async () => {}), detach: vi.fn(async () => {}),
      sendCommand: vi.fn(async (_target, method, params) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 }
        if (method === 'Page.captureScreenshot') return { data: 'cG5n' }
        if (method === 'DOMSnapshot.captureSnapshot') return { documents: [{}], strings: [] }
        if (method === 'Accessibility.getFullAXTree') return { nodes: [{}] }
        if (method === 'Runtime.evaluate') {
          if (params.expression.endsWith('.tag()')) return { result: { value: { captureId: `capture-${++captures}`, url: 'https://example.test/', content: '[17]<input />' } } }
          if (params.expression.includes('.prepare(')) return { result: { value: { x: 10, y: 20 } } }
          return { result: { value: params.contextId ? true : 'Page text' } }
        }
        return {}
      }),
    },
  }
  return { api: api as unknown as typeof chrome, store, listeners }
}
const result = { ok: true, tabId: 42, elements: { captureId: 'original' } } as ProbeResult

it('waits beyond 30 seconds, executes literal text with trusted tab commands, refreshes output and resets the deadline', async () => {
  const { api } = fixture()
  const feedback = createProbeFeedback(api)
  const session = (await feedback.start(result, 'owner'))!
  expect(session.expiresAt - Date.now()).toBe(FEEDBACK_WAIT_MS)
  await vi.advanceTimersByTimeAsync(31_000)
  const pending = feedback.handle({ operation: 'action', sessionId: session.id, tabId: 42, captureId: 'original', feedback: '{"action":"type","element_id":17,"value":"laptop"}' }, 'owner')
  await vi.runAllTimersAsync()
  const reply = await pending
  expect(reply).toMatchObject({ ok: true, actionCompleted: true, observation: { screenshot: 'data:image/png;base64,cG5n', elements: { captureId: 'capture-1' }, readableText: 'Page text', artifactErrors: {} } })
  expect(reply.session!.expiresAt - Date.now()).toBe(FEEDBACK_WAIT_MS)
  expect(api.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 42 }, 'Input.insertText', { text: 'laptop' })
  expect(api.debugger.detach).toHaveBeenCalledOnce()
  expect(api.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 42 }, 'Emulation.setFocusEmulationEnabled', { enabled: false })
})

it('survives manager recreation and continues multiple feedback rounds using the latest capture', async () => {
  const { api } = fixture()
  const session = (await createProbeFeedback(api).start(result, 'owner'))!
  for (const [index, captureId] of ['original', 'capture-1'].entries()) {
    await vi.advanceTimersByTimeAsync(45_000)
    const pending = createProbeFeedback(api).handle({ operation: 'action', sessionId: session.id, tabId: 42, captureId, feedback: { action: 'click', element_id: 17 } }, 'owner')
    await vi.runAllTimersAsync()
    expect(await pending).toMatchObject({ ok: true, observation: { elements: { captureId: `capture-${index + 1}` } } })
  }
  expect(api.debugger.attach).toHaveBeenCalledTimes(2)
})

it('rejects expired sessions even if the alarm has not fired, without attaching a debugger', async () => {
  const { api } = fixture()
  const feedback = createProbeFeedback(api)
  const session = (await feedback.start(result, 'owner'))!
  await vi.advanceTimersByTimeAsync(FEEDBACK_WAIT_MS)
  expect(await feedback.handle({ operation: 'refresh', sessionId: session.id, tabId: 42 }, 'owner')).toMatchObject({ ok: false, error: expect.stringContaining('timed out') })
  expect(api.debugger.attach).not.toHaveBeenCalled()
})

it.each([
  { captureId: 'stale', feedback: { action: 'click', element_id: 17 } },
  { captureId: 'original', feedback: '{' },
  { captureId: 'original', feedback: { action: 'execute', value: 'alert(1)' } },
])('keeps waiting after invalid feedback without executing anything: %j', async command => {
  const { api } = fixture()
  const feedback = createProbeFeedback(api)
  const session = (await feedback.start(result, 'owner'))!
  await vi.advanceTimersByTimeAsync(50_000)
  const reply = await feedback.handle({ operation: 'action', sessionId: session.id, tabId: 42, ...command }, 'owner')
  expect(reply.ok).toBe(false)
  expect(reply.session!.expiresAt - Date.now()).toBe(FEEDBACK_WAIT_MS)
  expect(api.debugger.attach).not.toHaveBeenCalled()
})

it('prevents commands from another control page or to an uncaptured tab and supports explicit stop', async () => {
  const { api } = fixture()
  const feedback = createProbeFeedback(api)
  const session = (await feedback.start(result, 'owner'))!
  expect((await feedback.handle({ operation: 'refresh', sessionId: session.id, tabId: 42 }, 'other')).ok).toBe(false)
  expect((await feedback.handle({ operation: 'refresh', sessionId: session.id, tabId: 99 }, 'owner')).ok).toBe(false)
  expect(await feedback.handle({ operation: 'stop', sessionId: session.id }, 'owner')).toEqual({ ok: true })
  expect((await feedback.handle({ operation: 'status', sessionId: session.id }, 'owner')).ok).toBe(false)
  expect(api.debugger.attach).not.toHaveBeenCalled()
})

it('always detaches after capture failure and reports that the action already completed', async () => {
  const { api } = fixture()
  const original = vi.mocked(api.debugger.sendCommand).getMockImplementation()!
  vi.mocked(api.debugger.sendCommand).mockImplementation(async (...args) => { if (args[1] === 'Page.captureScreenshot') throw new Error('Screenshot unavailable'); return original(...args) })
  const feedback = createProbeFeedback(api)
  const session = (await feedback.start(result, 'owner'))!
  const pending = feedback.handle({ operation: 'action', sessionId: session.id, tabId: 42, captureId: 'original', feedback: { action: 'click', element_id: 17 } }, 'owner')
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject({ ok: false, actionCompleted: true, error: 'Screenshot unavailable' })
  expect(api.debugger.detach).toHaveBeenCalledOnce()
  expect(vi.mocked(api.debugger.sendCommand).mock.calls.filter(([, method, params]) => method === 'Input.dispatchMouseEvent' && (params as { type?: string } | undefined)?.type === 'mouseReleased')).toHaveLength(1)
})

