import { createWorkflowRunner } from '../../../../browser-extension/src/workflowRunner'
import { createListingCollection } from '../../../../browser-extension/src/listingCollection'
import { executionStoreFixture } from './executionStoreFixture'
import { queueLinks, workflowInput, type SaveAck } from '../../../../browser-extension/src/queueDiscovery'
import type { UIAction } from '../../features/apartment-search/types/actionProtocol'
import type { createTaskCreationClient } from '../../../../browser-extension/src/taskCreationClient'

vi.mock('../../../../browser-extension/src/listingCollection', () => ({ createListingCollection: vi.fn() }))
const task_id = '22345678-1234-4234-8234-123456789012', key = '12345678-1234-4234-8234-123456789012'
const url = 'https://www.apartments.com/fixture/abc1234/'
async function fixture(stuck = false) {
  const store = executionStoreFixture(), events: string[] = []
  await store.acceptInput({ task_id, key, origin: 'https://localhost:5173', frontend_tab_id: 7, input: { version: 1, requirements: 'Offline workflow', target_sites: ['https://www.apartments.com/'] } })
  const initial = await store.updateWorkflow(task_id, state => state)
  async function capture() {
    await store.saveCapture({ task_id, ss_id: crypto.randomUUID(), status: 'completed', target_site: 'https://www.apartments.com/', compact_element_map_file: 'map.json',
      listing_links: [{ element_id: 12, href: url }], workflow: workflowInput((await store.getWorkflow(task_id))!) })
  }
  await capture()
  const api = { alarms: { create: vi.fn(), clear: vi.fn(async () => true), onAlarm: { addListener: vi.fn() } },
    storage: { session: { remove: vi.fn() } }, tabs: { remove: vi.fn(async () => {}) } } as unknown as typeof chrome
  const client = {
    reportWorking: vi.fn(async () => 'continue' as const),
    reportStuck: vi.fn(async () => { events.push('stuck'); return { task_id, state: 'failed' } }),
    saveCollection: vi.fn(async (_id: string, _key: string, content: { kind: 'queue' | 'data'; listings?: { status: string }[] }) => {
      events.push(content.kind)
      return { task_id, kind: content.kind, saved: true,
        successful: content.listings?.filter(item => item.status === 'success').length ?? 0, failed: content.listings?.filter(item => item.status === 'failure').length ?? 0 } satisfies SaveAck
    }),
  }
  const collector = { collect: vi.fn(async () => {
    expect(events).toEqual(['queue']); events.push('collect')
    await store.saveListing(task_id, { url, captured_at: '2026-12-16T00:00:00.000000Z', status: 'success', text: 'Readable listing', screenshot: 'data:image/png;base64,iVBORw0KGgo=', reason: null })
    return store.getListings(task_id)
  }) }
  vi.mocked(createListingCollection).mockReturnValue(collector)
  let runner: ReturnType<typeof createWorkflowRunner>
  const transport = { stopped: new Set<string>(), deliver: vi.fn(async () => {
    const state = (await store.getWorkflow(task_id))!, current = (await store.getCapture(task_id))!
    const assessment = state.last_action ? { previous_ss_id: state.last_action.ss_id, status: stuck ? 'no_progress' as const : 'progress' as const, reason: 'Offline observation' } : null
    let action: UIAction
    if (stuck) action = state.no_progress_count >= 1 ? { type: 'action', task_id, ss_id: current.ss_id, action: 'stop_stuck', text: 'Filter remained unchecked', assessment } : { type: 'action', task_id, ss_id: current.ss_id, action: 'click', element_id: 12, assessment }
    else if (state.phase === 'filtering') action = { type: 'action', task_id, ss_id: current.ss_id, action: 'filters_ready', assessment }
    else if (!state.entries.length) action = { type: 'action', task_id, ss_id: current.ss_id, action: 'queue_listings', listing_element_ids: [12], assessment }
    else action = { type: 'action', task_id, ss_id: current.ss_id, action: 'queue_complete', evidence: 'total_reconciled', expected_total: 1, text: 'One complete result', assessment }
    await runner.prepare(action)
    if (action.action === 'queue_listings') await store.updateWorkflow(task_id, item => queueLinks(item, action, current.listing_links!))
    await store.updateDelivery(action, { action, execution: 'executed' })
  }) }
  const next = { nextTurn: vi.fn(async () => capture()) }, notify = vi.fn()
  runner = createWorkflowRunner(api, store, client as unknown as ReturnType<typeof createTaskCreationClient>, next, transport, notify)
  return { store, client, collector, runner, transport, next, events, notify }
}
beforeEach(() => { vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => vi.restoreAllMocks())
it('runs filtering/discovery, waits for queue ACK, collects, then uploads final data once', async () => {
  const f = await fixture()
  await Promise.all([f.runner.run(task_id), f.runner.run(task_id)])
  expect(f.events).toEqual(['queue', 'collect', 'data'])
  expect(f.transport.deliver).toHaveBeenCalledTimes(3)
  expect(f.next.nextTurn).toHaveBeenCalledTimes(2)
  expect((await f.store.getWorkflow(task_id))?.phase).toBe('data_saved')
  await f.runner.run(task_id)
  expect(f.client.saveCollection).toHaveBeenCalledTimes(2)
})
it('ends stuck through the lifecycle and performs no additional capture or collection', async () => {
  const f = await fixture(true)
  await f.runner.run(task_id)
  expect(f.transport.deliver).toHaveBeenCalledTimes(3)
  expect(f.next.nextTurn).toHaveBeenCalledTimes(2)
  expect(f.client.reportStuck).toHaveBeenCalledOnce()
  expect(f.collector.collect).not.toHaveBeenCalled()
  expect(f.store.deleteTask).toHaveBeenCalledWith(task_id)
  expect(f.notify).toHaveBeenCalledWith(expect.anything(), 'Filter remained unchecked', true)
})
