import { createUIActionExecution } from '../../../../browser-extension/src/uiActionExecution'
import { annotationContext } from '../../../../browser-extension/src/annotatedScreenshot'
import { executionStoreFixture } from './executionStoreFixture'

vi.mock('../../../../browser-extension/src/annotatedScreenshot', () => ({ annotationContext: vi.fn() }))
const task_id = '22345678-1234-4234-8234-123456789012'
const ss_id = '32345678-1234-4234-8234-123456789012'
const key = '12345678-1234-4234-8234-123456789012'
const url = 'https://www.apartments.com/'
const action = { type: 'action' as const, task_id, ss_id, action: 'type' as const, element_id: 8, text: 'demo' }
async function fixture(site: 'https://www.apartments.com/' | 'https://www.wg-gesucht.de/' = url) {
  const url = site
  const store = executionStoreFixture()
  await store.acceptInput({ task_id, key, origin: 'https://localhost:5173', frontend_tab_id: 7, input: { version: 1, requirements: 'fixture', target_sites: [url] } })
  await store.saveCapture({ task_id, ss_id, status: 'completed', target_site: url, compact_element_map_file: 'map.json', tab_id: 42, capture_identity: { captureId: key, url, timeOrigin: 1 } })
  await store.updateDelivery(action, { acknowledged: true })
  const api = { tabs: { get: vi.fn(async () => ({ url })) }, debugger: { attach: vi.fn(), detach: vi.fn(), sendCommand: vi.fn() } } as unknown as typeof chrome
  const evaluate = vi.fn(async (_expression: string) => ({ success: true }))
  vi.mocked(annotationContext).mockResolvedValue({ evaluate } as unknown as Awaited<ReturnType<typeof annotationContext>>)
  const eligible = vi.fn(async () => true)
  return { store, api, evaluate, eligible, executor: createUIActionExecution(api, store, eligible) }
}
beforeEach(() => { vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => vi.restoreAllMocks())

it('executes on WG-Gesucht and refuses cross-site agent navigation', async () => {
  const wg = 'https://www.wg-gesucht.de/'
  const f = await fixture(wg)
  expect(await f.executor.execute(action)).toBe('executed')
  const next = { ...action, ss_id: '42345678-1234-4234-8234-123456789012', action: 'navigate' as const, element_id: null, text: null, url }
  const capture = await f.store.getCapture(task_id)
  await f.store.saveCapture({ ...capture!, ss_id: next.ss_id })
  expect(await f.executor.execute(next)).toBe('failed')
  expect((await f.store.getDelivery(task_id, next.ss_id))?.reason).toBe('UNSUPPORTED_NAVIGATION_TARGET')
})

it('executes once against captured identity and retains a durable receipt', async () => {
  const f = await fixture()
  expect(await f.executor.execute(action)).toBe('executed')
  expect(await f.executor.execute(action)).toBe('executed')
  expect(f.evaluate).toHaveBeenCalledTimes(3)
  expect(f.evaluate.mock.calls[0][0]).toContain(key)
  expect((await f.store.getDelivery(task_id, ss_id))?.execution).toBe('executed')
  expect(f.api.debugger.detach).toHaveBeenCalledOnce()
})
it('validates the captured document before filter handoff without dispatching a browser effect', async () => {
  const f = await fixture()
  const ready = { type: 'action' as const, task_id, ss_id, action: 'filters_ready' as const }
  expect(await f.executor.execute(ready)).toBe('executed')
  expect(await f.executor.execute(ready)).toBe('executed')
  expect((await f.store.getDelivery(task_id, ss_id))?.action).toEqual(ready)
  expect(f.api.debugger.attach).toHaveBeenCalledOnce()
  expect(f.evaluate).toHaveBeenCalledOnce()
  expect(vi.mocked(f.api.debugger.sendCommand).mock.calls.every(([, method]) => method === 'Emulation.setFocusEmulationEnabled')).toBe(true)
})
it('refuses stale navigation before attaching or typing', async () => {
  const f = await fixture(); (f.api.tabs.get as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ url: 'https://www.apartments.com/other' })
  expect(await f.executor.execute(action)).toBe('failed')
  expect(f.api.debugger.attach).not.toHaveBeenCalled()
  expect(f.evaluate).not.toHaveBeenCalled()
})
it('verifies document identity through the captured helper when Chrome omits Tab.url', async () => {
  const f = await fixture(); (f.api.tabs.get as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 42 })
  expect(await f.executor.execute(action)).toBe('executed')
  expect(f.evaluate).toHaveBeenCalledTimes(3)
})
it('does not repeat an interrupted browser effect after restart', async () => {
  const f = await fixture(); await f.store.updateDelivery(action, { execution: 'executing' })
  expect(await f.executor.execute(action)).toBe('uncertain')
  expect(f.evaluate).not.toHaveBeenCalled()
})
it('checks current task eligibility before dispatching browser actions', async () => {
  const f = await fixture(); f.eligible.mockResolvedValue(false)
  expect(await f.executor.execute(action)).toBe('failed')
  expect(f.evaluate).not.toHaveBeenCalled()
})

it('dispatches native mouse events using the captured target coordinates and deduplicates replay', async () => {
  const f = await fixture()
  f.evaluate.mockResolvedValue({ success: true, x: 20, y: 30 } as { success: boolean })
  const click = { type: 'action' as const, task_id, ss_id, action: 'click' as const, element_id: 0 }
  expect(await f.executor.execute(click)).toBe('executed')
  expect(await f.executor.execute(click)).toBe('executed')
  const events = vi.mocked(f.api.debugger.sendCommand).mock.calls.filter(([, method]) => method === 'Input.dispatchMouseEvent')
  expect(events.map(([, , parameters]) => parameters)).toEqual([
    { type: 'mouseMoved', x: 20, y: 30 },
    { type: 'mousePressed', x: 20, y: 30, button: 'left', buttons: 1, clickCount: 1 },
    { type: 'mouseReleased', x: 20, y: 30, button: 'left', buttons: 0, clickCount: 1 },
  ])
})

it.each(['Enter', 'Tab', 'Space', 'a'])('dispatches native %s key events after focusing the captured element', async key => {
  const f = await fixture()
  expect(await f.executor.execute({ type: 'action', task_id, ss_id, action: 'press', element_id: 0, key })).toBe('executed')
  const events = vi.mocked(f.api.debugger.sendCommand).mock.calls.filter(([, method]) => method === 'Input.dispatchKeyEvent')
  expect(events).toHaveLength(2)
  expect(events[0][2]).toMatchObject({ type: 'keyDown', key: key === 'Space' ? ' ' : key })
  expect(events[1][2]).toMatchObject({ type: 'keyUp' })
})

it.each([
  { action: 'select' as const, element_id: 0, value: 'studio' },
  { action: 'scroll' as const, element_id: null, direction: 'down' as const, pixels: 500 },
])('passes $action parameters and screenshot identity to the isolated helper', async fields => {
  const f = await fixture()
  expect(await f.executor.execute({ type: 'action', task_id, ss_id, ...fields })).toBe('executed')
  for (const [name, value] of Object.entries(fields)) expect(f.evaluate.mock.calls[1][0]).toContain(JSON.stringify(name) + ':' + JSON.stringify(value))
})

it('navigates the existing execution tab and retains replay protection', async () => {
  const f = await fixture()
  const navigate = { type: 'action' as const, task_id, ss_id, action: 'navigate' as const, url: url + 'new-york-ny/' }
  expect(await f.executor.execute(navigate)).toBe('executed')
  expect(await f.executor.execute(navigate)).toBe('executed')
  expect(f.api.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 42 }, 'Page.navigate', { url: navigate.url })
  expect(vi.mocked(f.api.debugger.sendCommand).mock.calls.filter(([, method]) => method === 'Page.navigate')).toHaveLength(1)
})

it('goes back using the previous browser history entry', async () => {
  const f = await fixture()
  vi.mocked(f.api.debugger.sendCommand).mockImplementation(async (_target, method) => method === 'Page.getNavigationHistory' ? { currentIndex: 1, entries: [{ id: 11 }, { id: 12 }] } : {})
  expect(await f.executor.execute({ type: 'action', task_id, ss_id, action: 'back' })).toBe('executed')
  expect(f.api.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 42 }, 'Page.navigateToHistoryEntry', { entryId: 11 })
})

it('reports missing browser history without attempting navigation', async () => {
  const f = await fixture()
  vi.mocked(f.api.debugger.sendCommand).mockImplementation(async () => ({ currentIndex: 0, entries: [{ id: 11 }] }))
  expect(await f.executor.execute({ type: 'action', task_id, ss_id, action: 'back' })).toBe('failed')
  expect((await f.store.getDelivery(task_id, ss_id))?.reason).toBe('NO_HISTORY')
  expect(vi.mocked(f.api.debugger.sendCommand).mock.calls.some(([, method]) => method === 'Page.navigateToHistoryEntry')).toBe(false)
})

it.each(['STALE_CAPTURE', 'ELEMENT_UNAVAILABLE', 'OPTION_UNAVAILABLE'])('does not dispatch native input after helper rejects %s', async reason => {
  const f = await fixture(); f.evaluate.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error(reason))
  expect(await f.executor.execute({ type: 'action', task_id, ss_id, action: 'click', element_id: 0 })).toBe('failed')
  expect(vi.mocked(f.api.debugger.sendCommand).mock.calls.some(([, method]) => method.startsWith('Input.'))).toBe(false)
  expect(f.api.debugger.detach).toHaveBeenCalledOnce()
})

it('does not repeat a click when dispatch may have occurred before connection loss', async () => {
  const f = await fixture()
  f.evaluate.mockResolvedValue({ success: true, x: 20, y: 30 } as { success: boolean })
  vi.mocked(f.api.debugger.sendCommand).mockImplementation(async (_target, method) => {
    if (method === 'Input.dispatchMouseEvent') throw new Error('Debugger disconnected')
  })
  const click = { type: 'action' as const, task_id, ss_id, action: 'click' as const, element_id: 0 }
  expect(await f.executor.execute(click)).toBe('uncertain')
  expect(await f.executor.execute(click)).toBe('uncertain')
  expect(f.evaluate).toHaveBeenCalledTimes(2)
})

it('treats a destroyed screenshot context as stale before dispatch, including same-URL reloads', async () => {
  const f = await fixture(); f.evaluate.mockRejectedValue(new Error('Cannot find context with specified id'))
  expect(await f.executor.execute({ type: 'action', task_id, ss_id, action: 'click', element_id: 0 })).toBe('failed')
  expect((await f.store.getDelivery(task_id, ss_id))?.reason).toBe('STALE_CAPTURE')
  expect(vi.mocked(f.api.debugger.sendCommand).mock.calls.some(([, method]) => method.startsWith('Input.'))).toBe(false)
})

it('logs the specific link failure while preserving the rejection code and leaving the queue unchanged', async () => {
  const f = await fixture()
  f.evaluate.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error('STALE_LISTING_REFERENCE:LISTING_URL_UNRECOGNIZED:12'))
  const queue = { type: 'action' as const, task_id, ss_id, action: 'queue_listings' as const, listing_element_ids: [12] }
  expect(await f.executor.execute(queue)).toBe('failed')
  expect((await f.store.getDelivery(task_id, ss_id))?.reason).toBe('STALE_LISTING_REFERENCE')
  expect((await f.store.getWorkflow(task_id))?.entries ?? []).toEqual([])
  const records = vi.mocked(console.warn).mock.calls.map(([message]) => JSON.parse(message as string))
  expect(records).toContainEqual(expect.objectContaining({ event: 'apartment.extension.listing_reference_rejected',
    element_id: 12, diagnosis: 'LISTING_URL_UNRECOGNIZED', task_id, ss_id }))
})

it.each([false, true])('permits an unqueued navigation candidate while blocking a known queued listing (queued=%s)', async queued => {
  const f = await fixture()
  const href = `${url}next`
  const current = await f.store.getCapture(task_id)
  await f.store.saveCapture({ ...current!, listing_links: [{ element_id: 0, href }] })
  await f.store.updateWorkflow(task_id, state => ({ ...state, phase: 'queue_discovery', entries: queued ? [{ url: href, ss_id }] : [] }))
  f.evaluate.mockResolvedValue({ success: true, x: 20, y: 30 } as { success: boolean })
  expect(await f.executor.execute({ type: 'action', task_id, ss_id, action: 'click', element_id: 0 })).toBe(queued ? 'failed' : 'executed')
})


it('uses browser editing and verifies retention before recording type execution', async () => {
  const f = await fixture()
  expect(await f.executor.execute(action)).toBe('executed')
  const commands = vi.mocked(f.api.debugger.sendCommand).mock.calls
  expect(commands).toContainEqual([expect.anything(), 'Input.insertText', { text: 'demo' }])
  expect(f.evaluate.mock.calls.at(-1)?.[0]).toContain('verifyCapturedInput')
})

it('marks a rejected edit uncertain and never redispatches it', async () => {
  const f = await fixture()
  f.evaluate.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error('INPUT_NOT_RETAINED'))
  expect(await f.executor.execute(action)).toBe('uncertain')
  expect(await f.executor.execute(action)).toBe('uncertain')
  expect((await f.store.getDelivery(task_id, ss_id))?.reason).toBe('INPUT_NOT_RETAINED')
  expect(vi.mocked(f.api.debugger.sendCommand).mock.calls.filter(([, method]) => method === 'Input.insertText')).toHaveLength(1)
})
