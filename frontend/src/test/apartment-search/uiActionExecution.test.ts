import { createUIActionExecution } from '../../../../browser-extension/src/uiActionExecution'
import { annotationContext } from '../../../../browser-extension/src/annotatedScreenshot'
import { executionStoreFixture } from './executionStoreFixture'

vi.mock('../../../../browser-extension/src/annotatedScreenshot', () => ({ annotationContext: vi.fn() }))
const task_id = '22345678-1234-4234-8234-123456789012'
const ss_id = '32345678-1234-4234-8234-123456789012'
const key = '12345678-1234-4234-8234-123456789012'
const url = 'https://www.apartments.com/'
const action = { type: 'action' as const, task_id, ss_id, action: 'type' as const, element_id: 8, text: 'demo' }
async function fixture() {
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

it('executes once against captured identity and retains a durable receipt', async () => {
  const f = await fixture()
  expect(await f.executor.execute(action)).toBe('executed')
  expect(await f.executor.execute(action)).toBe('executed')
  expect(f.evaluate).toHaveBeenCalledOnce()
  expect(f.evaluate.mock.calls[0][0]).toContain(key)
  expect((await f.store.getDelivery(task_id, ss_id))?.execution).toBe('executed')
  expect(f.api.debugger.detach).toHaveBeenCalledOnce()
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
  expect(f.evaluate).toHaveBeenCalledOnce()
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
