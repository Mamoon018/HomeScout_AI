import { createListingCollection } from '../../../../browser-extension/src/listingCollection'
import { executionStoreFixture } from './executionStoreFixture'
import { initialWorkflow, type SaveAck } from '../../../../browser-extension/src/queueDiscovery'

const task_id = '22345678-1234-4234-8234-123456789012'
const url = (i: number) => `https://www.apartments.com/fixture/${String(i).padStart(7, 'a')}/`
async function fixture(count = 12) {
  const store = executionStoreFixture()
  const entries = Array.from({ length: count }, (_, i) => ({ url: url(i), ss_id: crypto.randomUUID() }))
  const initial = { ...initialWorkflow(task_id), phase: 'collecting' as const, entries }
  const queue_ack: SaveAck = { task_id, kind: 'queue', saved: true, successful: 0, failed: 0 }
  const state = await store.updateWorkflow(task_id, () => ({ ...initial, queue_ack }))
  const tabs = new Map<number, string>(), opened: number[] = []
  let next = 100, maxTabs = 0
  const api = { tabs: {
    create: vi.fn(async ({ url: source, active }: { url: string; active: boolean }) => { expect(active).toBe(false); const id = ++next; tabs.set(id, source); opened.push(id); maxTabs = Math.max(maxTabs, tabs.size); return { id } }),
    get: vi.fn(async (id: number) => ({ id, url: tabs.get(id) })),
    remove: vi.fn(async (id: number) => { expect((await store.getListings(task_id)).some(item => item.url === tabs.get(id))).toBe(true); tabs.delete(id) }),
  }, debugger: { attach: vi.fn(), detach: vi.fn(), sendCommand: vi.fn(async ({ tabId }: { tabId: number }, method: string) => {
    if (method === 'Page.captureScreenshot') return { data: 'iVBORw0KGgo=' }
    return { result: { value: { url: tabs.get(tabId), timeOrigin: 1, text: tabs.get(tabId) === url(1) ? 'Access denied' : 'Readable apartment details', ready: true } } }
  }) } } as unknown as typeof chrome
  const eligible = vi.fn(async () => true)
  return { api, store, state, eligible, tabs, opened, max: () => maxTabs, collector: createListingCollection(api, store, eligible) }
}
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
it('opens nothing before an exact matching queue ACK', async () => {
  const f = await fixture(1)
  await expect(f.collector.collect({ ...f.state, queue_ack: undefined })).rejects.toThrow('ACK_REQUIRED')
  await expect(f.collector.collect({ ...f.state, queue_ack: { ...f.state.queue_ack!, task_id: crypto.randomUUID() } })).rejects.toThrow('ACK_REQUIRED')
  await expect(f.collector.collect({ ...f.state, queue_ack: { ...f.state.queue_ack!, kind: 'data' } })).rejects.toThrow('ACK_REQUIRED')
  expect(f.api.tabs.create).not.toHaveBeenCalled()
})

it.each([
  ['https://www.wg-gesucht.de/wg-zimmer-in-Berlin.14393093.html', 'success'],
  ['https://www.wg-gesucht.de/wg-zimmer-in-Berlin.14393094.html', 'failure'],
])('checks WG listing identity after redirect to %s', async (actual, status) => {
  const f = await fixture(1)
  const source = 'https://www.wg-gesucht.de/14393093.html'
  const state = await f.store.updateWorkflow(task_id, state => ({ ...state, entries: [{ url: source, ss_id: crypto.randomUUID() }] }))
  vi.mocked(f.api.debugger.sendCommand).mockImplementation(async (_target, method) => method === 'Page.captureScreenshot'
    ? { data: 'iVBORw0KGgo=' }
    : { result: { value: { url: actual, timeOrigin: 1, text: 'Readable WG listing', ready: true } } })
  const work = f.collector.collect(state)
  await vi.runAllTimersAsync()
  expect((await work)[0]).toMatchObject({ url: source, status, ...(status === 'failure' ? { reason: 'LISTING_REDIRECTED' } : {}) })
  expect(f.tabs.size).toBe(0)
})
it('refills at most ten tabs, saves before closing, and continues after exhausted failures', async () => {
  const f = await fixture()
  const work = f.collector.collect(f.state)
  await vi.runAllTimersAsync()
  const outcomes = await work
  expect(f.max()).toBeLessThanOrEqual(10)
  expect(f.opened).toHaveLength(13) // 12 listings; one blocked listing retries once.
  expect(outcomes).toHaveLength(12)
  expect(outcomes.filter(item => item.status === 'success')).toHaveLength(11)
  expect(outcomes.find(item => item.url === url(1))?.status).toBe('failure')
  expect(f.tabs.size).toBe(0)
  expect(f.store.saveListing).toHaveBeenCalled()
})

it.each([
  ['https://www.wg-gesucht.de/wg-zimmer-in-Berlin.8.0.1.0.html?asset_id=14393093', 'https://www.wg-gesucht.de/wg-zimmer-in-Berlin.14393093.html', 'success'],
  ['https://www.wg-gesucht.de/new-path?listing=abc', 'https://www.wg-gesucht.de/new-path?listing=abc', 'success'],
  ['https://www.wg-gesucht.de/new-path?listing=abc', 'https://www.wg-gesucht.de/another-valid-format?room=abc', 'success'],
  ['https://www.wg-gesucht.de/new-path?listing=abc', 'https://unrelated.example/room', 'failure'],
])('collects unfamiliar observed URL forms without requiring a known path: %s', async (source, actual, status) => {
  const f = await fixture(1)
  const state = await f.store.updateWorkflow(task_id, state => ({ ...state, entries: [{ url: source, ss_id: crypto.randomUUID() }] }))
  vi.mocked(f.api.debugger.sendCommand).mockImplementation(async (_target, method) => method === 'Page.captureScreenshot'
    ? { data: 'iVBORw0KGgo=' } : { result: { value: { url: actual, timeOrigin: 1, text: 'Readable room details', ready: true } } })
  const work = f.collector.collect(state)
  await vi.runAllTimersAsync()
  expect((await work)[0]).toMatchObject({ url: source, status, ...(status === 'failure' ? { reason: 'LISTING_REDIRECTED' } : {}) })
})
it('stops creating tabs when the parent task is cancelled', async () => {
  const f = await fixture(1); f.eligible.mockResolvedValue(false)
  await expect(f.collector.collect(f.state)).rejects.toThrow('TASK_STOPPED')
  expect(f.api.tabs.create).not.toHaveBeenCalled()
})
it('reuses persisted owned tabs after a worker interruption rather than opening another pool', async () => {
  const f = await fixture(1)
  f.tabs.set(99, url(0))
  const resumed = await f.store.updateWorkflow(task_id, state => ({ ...state, worker_tabs: [{ tab_id: 99, url: url(0) }], listing_attempts: { [url(0)]: 1 } }))
  const work = f.collector.collect(resumed)
  await vi.runAllTimersAsync()
  expect((await work)[0].status).toBe('success')
  expect(f.api.tabs.create).not.toHaveBeenCalled()
  expect(f.tabs.size).toBe(0)
  expect((await f.store.getWorkflow(task_id))?.listing_attempts[url(0)]).toBe(2)
})
it('records exhausted interrupted attempts and closes their owned tab without opening another one', async () => {
  const f = await fixture(1)
  f.tabs.set(99, url(0))
  const resumed = await f.store.updateWorkflow(task_id, state => ({ ...state, worker_tabs: [{ tab_id: 99, url: url(0) }], listing_attempts: { [url(0)]: 2 } }))
  const final = await f.collector.collect(resumed)
  expect(final[0].status).toBe('failure')
  expect(f.api.tabs.create).not.toHaveBeenCalled()
  expect(f.tabs.size).toBe(0)
  expect((await f.store.getWorkflow(task_id))?.worker_tabs).toEqual([])
})
