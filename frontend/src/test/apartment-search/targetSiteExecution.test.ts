/// <reference types="chrome" />
import { createTargetSiteExecution } from '../../../../browser-extension/src/targetSiteExecution'
import { annotatedScreenshot } from '../../../../browser-extension/src/annotatedScreenshot'
import { executionStoreFixture } from './executionStoreFixture'

vi.mock('../../../../browser-extension/src/annotatedScreenshot', () => ({ annotatedScreenshot: vi.fn() }))
const task_id = '22345678-1234-4234-8234-123456789012'
const input = { task_id, key: '12345678-1234-4234-8234-123456789012', origin: 'https://localhost:5173', frontend_tab_id: 7,
  input: { version: 1 as const, requirements: 'Near a tram', target_sites: ['https://www.apartments.com/'] } }
const identity = { url: 'https://www.apartments.com/', timeOrigin: 1, signature: 'stable-controls' }
function fixture() {
  const store = executionStoreFixture()
  const sendCommand = vi.fn(async (_target: unknown, method: string, params?: { expression?: string }) => {
    if (method === 'Runtime.evaluate') return { result: { value: params?.expression?.includes('querySelectorAll') ? identity : identity } }
    return {}
  })
  const api = { tabs: { get: vi.fn(async () => ({ windowId: 3 })), create: vi.fn(async () => ({ id: 42 })) },
    debugger: { attach: vi.fn(), detach: vi.fn(), sendCommand },
    alarms: { create: vi.fn(), clear: vi.fn(), onAlarm: { addListener: vi.fn() } } } as unknown as typeof chrome
  const deliver = vi.fn()
  const worker = createTargetSiteExecution(api, store, deliver)
  return { store, api, deliver, worker, sendCommand }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(annotatedScreenshot).mockResolvedValue({ screenshot: 'data:image/png;base64,cG5n', executionContextId: 1, elements: { ...identity, captureId: task_id, title: 'Apartments', header: '', footer: '', content: '[0]<button>Search</button>', viewport: { width: 800, height: 600, devicePixelRatio: 1 }, scope: 'Visible controls' } })
})
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); vi.restoreAllMocks() })

it('does nothing before a persisted receipt and ignores other events', async () => {
  const f = fixture()
  await f.worker.onMessage({ type: 'target_site_received', task_id })
  expect(f.api.tabs.create).not.toHaveBeenCalled()
})

it('opens and persists the WG-Gesucht homepage from the selected input', async () => {
  const f = fixture()
  const wg = 'https://www.wg-gesucht.de/'
  await f.store.acceptInput({ ...input, input: { ...input.input, target_sites: [wg] } })
  f.sendCommand.mockResolvedValue({ result: { value: { ...identity, url: wg } } } as never)
  vi.mocked(annotatedScreenshot).mockResolvedValue({ screenshot: 'data:image/png;base64,cG5n', executionContextId: 1,
    elements: { ...identity, url: wg, captureId: task_id, title: 'WG-Gesucht', header: '', footer: '', content: '[0]<button>Search</button>', viewport: { width: 800, height: 600, devicePixelRatio: 1 }, scope: 'Visible controls' } })
  const work = f.worker.onMessage({ type: 'target_site_received', task_id })
  await vi.runAllTimersAsync(); await work
  expect(f.api.tabs.create).toHaveBeenCalledWith({ active: false, url: wg, windowId: 3 })
  expect(await f.store.getCapture(task_id)).toMatchObject({ status: 'completed', target_site: wg })
})
it('captures only the assigned inactive tab, stores the file separately, and redelivers duplicate receipts', async () => {
  const f = fixture()
  await f.store.acceptInput(input)
  const work = f.worker.onMessage({ type: 'target_site_received', task_id })
  const duplicate = f.worker.onMessage({ type: 'target_site_received', task_id })
  expect(work).toBe(duplicate)
  await vi.runAllTimersAsync(); await work
  expect(f.api.tabs.create).toHaveBeenCalledWith({ active: false, url: identity.url, windowId: 3 })
  expect(f.sendCommand.mock.calls.every(([target]) => (target as { tabId: number }).tabId === 42)).toBe(true)
  expect(f.api.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 42 }, 'Emulation.setFocusEmulationEnabled', { enabled: false })
  expect(f.api.debugger.detach).toHaveBeenCalledWith({ tabId: 42 })
  const capture = await f.store.getCapture(task_id)
  expect(capture).toMatchObject({ status: 'completed', compact_element_map: expect.any(Blob) })
  expect(await f.store.getInput(task_id)).toEqual(input)
  expect(f.deliver.mock.calls.at(-1)?.[1]).not.toHaveProperty('compact_element_map')
  expect(f.deliver.mock.calls.at(-1)?.[1].compact_element_map_file).toMatch(/\.elements\.json$/)
  await f.worker.onMessage({ type: 'target_site_received', task_id })
  expect(f.api.tabs.create).toHaveBeenCalledOnce()
  expect(annotatedScreenshot).toHaveBeenCalledOnce()
  const events = vi.mocked(console.info).mock.calls.map(([message]) => JSON.parse(message as string))
  expect(events).toContainEqual(expect.objectContaining({ event: 'apartment.extension.capture_record_stored', task_id, status: 'completed', ss_id: capture!.ss_id }))
  expect(events.at(-1)).toMatchObject({ event: 'apartment.extension.capture_redelivered', task_id })
  // Execution diagnostics must not dump the user's brief or captured page data.
  const logs = JSON.stringify(events)
  expect(logs).not.toContain(input.input.requirements)
  expect(logs).not.toContain('data:image/png')
  expect(logs).not.toContain('[0]<button>')
})
it('reuses a persisted execution tab after a worker restart', async () => {
  const f = fixture(); await f.store.acceptInput(input)
  await f.store.saveCapture({ task_id, ss_id: task_id, status: 'capturing', target_site: identity.url as 'https://www.apartments.com/', tab_id: 42, compact_element_map_file: 'saved.elements.json' })
  await f.worker.recover()
  expect(f.api.alarms.create).toHaveBeenCalledWith('target-site:' + task_id, { delayInMinutes: 1 })
  const work = f.worker.onMessage({ type: 'target_site_received', task_id })
  await vi.runAllTimersAsync(); await work
  expect(f.api.tabs.create).not.toHaveBeenCalled()
  expect(await f.store.getCapture(task_id)).toMatchObject({ status: 'completed', ss_id: task_id, tab_id: 42 })
})
it('discards mismatched screenshot/map pairs and restores the debugger', async () => {
  const f = fixture(); await f.store.acceptInput(input)
  vi.mocked(annotatedScreenshot).mockReset().mockResolvedValue({ screenshot: 'data:image/png;base64,cG5n', executionContextId: 1, elements: { ...identity, timeOrigin: 2, captureId: task_id, title: '', header: '', content: '', footer: '', viewport: { width: 800, height: 600, devicePixelRatio: 1 }, scope: '' } })
  const work = f.worker.onMessage({ type: 'target_site_received', task_id })
  await vi.runAllTimersAsync(); await work
  expect(await f.store.getCapture(task_id)).toMatchObject({ status: 'failed', error: expect.stringContaining('navigated') })
  expect((await f.store.getCapture(task_id))?.annotated_screenshot).toBeUndefined()
  expect(f.api.debugger.detach).toHaveBeenCalledOnce()
  expect(vi.mocked(console.error).mock.calls.map(([message]) => JSON.parse(message as string))).toContainEqual(expect.objectContaining({ event: 'apartment.extension.capture_failed', task_id, stage: 'annotated_capture' }))
})
it('bounds readiness waiting and never captures unusable controls', async () => {
  const f = fixture(); await f.store.acceptInput(input)
  f.sendCommand.mockResolvedValue({ result: { value: null } } as never)
  const work = f.worker.onMessage({ type: 'target_site_received', task_id })
  await vi.runAllTimersAsync(); await work
  expect(await f.store.getCapture(task_id)).toMatchObject({ status: 'failed', error: expect.stringContaining('45 seconds') })
  expect(annotatedScreenshot).not.toHaveBeenCalled()
  expect(f.api.debugger.detach).toHaveBeenCalledOnce()
  expect(vi.mocked(console.error).mock.calls.map(([message]) => JSON.parse(message as string))).toContainEqual(expect.objectContaining({ event: 'apartment.extension.capture_failed', task_id, stage: 'wait_for_controls' }))
})
