import { act, renderHook } from '@testing-library/react'
import { useApartmentSearch } from '@/features/apartment-search/hooks/useApartmentSearch'
import { createBrowserExtensionAdapter } from '@/features/apartment-search/api/browserExtensionAdapter'
import { apartmentInput, apartmentTaskBody as task } from '@/mocks/fixtures/apartmentTaskBodies'
import type { TaskOutcome, TaskReference } from '@/features/apartment-search/types/task'

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
const ok = (value: TaskReference): TaskOutcome<TaskReference> => ({ ok: true, value })
const statusApi = () => ({ getTaskStatus: vi.fn().mockResolvedValue(ok(task)), cancelTask: vi.fn().mockResolvedValue(ok({ ...task, state: 'cancelled', updated_at: '2026-12-07T12:00:00.000002Z' })) })

function browserBridge() {
  const ports: { message: (raw: unknown) => void; disconnect: () => void; postMessage: ReturnType<typeof vi.fn> }[] = []
  const runtime = { connect: vi.fn(() => {
    const channel = { message: (raw: unknown) => { void raw }, disconnect: () => {}, postMessage: vi.fn() }
    ports.push(channel)
    return { postMessage: channel.postMessage, disconnect: vi.fn(),
      onMessage: { addListener: (listener: typeof channel.message) => { channel.message = listener } },
      onDisconnect: { addListener: (listener: () => void) => { channel.disconnect = listener } } }
  }) } as unknown as NonNullable<Parameters<typeof createBrowserExtensionAdapter>[1]>
  return { adapter: createBrowserExtensionAdapter('a'.repeat(32), runtime), ports }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it('sends one receipt for the initial real-bridge confirmation and another after reconnect/redelivery', async () => {
  sessionStorage.clear()
  const bridge = browserBridge()
  const { result, unmount } = renderHook(() => useApartmentSearch({ adapter: bridge.adapter, api: statusApi() }))
  let starting!: Promise<void>
  act(() => { starting = result.current.start(apartmentInput) })
  const key = result.current.state.intent!.idempotency_key
  const delivery = { protocol_version: 1, kind: 'confirmation', key, outcome: ok(task) }
  await act(async () => { bridge.ports[0].message(delivery); await starting })
  const receipts = (index: number) => bridge.ports[index].postMessage.mock.calls.filter(([message]) => message.kind === 'received')
  expect(result.current.state.task).toEqual(task)
  expect(receipts(0)).toHaveLength(1)
  // The worker may redeliver if the original receipt was lost in transit.
  await act(async () => { bridge.ports[0].message(delivery) })
  expect(receipts(0)).toHaveLength(2)
  act(() => { bridge.ports[0].disconnect() })
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(bridge.ports[1].postMessage).toHaveBeenCalledWith({ protocol_version: 1, kind: 'recover', key, resume: false })
  await act(async () => { bridge.ports[1].message(delivery) })
  expect(receipts(1)).toHaveLength(1)
  expect(result.current.state.task?.task_id).toBe(task.task_id)
  unmount(); sessionStorage.clear()
})

it('acknowledges a late real-bridge confirmation even when the controller timed out before the adapter waiter', async () => {
  sessionStorage.clear()
  const bridge = browserBridge()
  const { result, unmount } = renderHook(() => useApartmentSearch({ adapter: bridge.adapter, api: statusApi(), initiationTimeoutMs: 30 }))
  let starting!: Promise<void>
  act(() => { starting = result.current.start(apartmentInput) })
  const key = result.current.state.intent!.idempotency_key
  await act(async () => { await vi.advanceTimersByTimeAsync(30); await starting })
  expect(result.current.state.uncertainty).toBe('initiation')
  await act(async () => { bridge.ports[0].message({ protocol_version: 1, kind: 'confirmation', key, outcome: ok(task) }) })
  expect(result.current.state.task).toEqual(task)
  expect(bridge.ports[0].postMessage.mock.calls.filter(([message]) => message.kind === 'received')).toHaveLength(1)
  unmount(); sessionStorage.clear()
})

it('adopts late confirmation after the 60-second default and acknowledges only matching identity', async () => {
  sessionStorage.clear()
  let deliver!: (delivery: { key: string; outcome: TaskOutcome<TaskReference> }) => void
  const pending = deferred<TaskOutcome<TaskReference>>()
  const adapter = { initiate: vi.fn(() => pending.promise), recover: vi.fn(),
    subscribe: vi.fn(listener => { deliver = listener; return vi.fn() }), acknowledge: vi.fn(), disconnect: vi.fn() }
  const api = statusApi()
  const { result, unmount } = renderHook(() => useApartmentSearch({ adapter, api }))
  let starting!: Promise<void>
  act(() => { starting = result.current.start(apartmentInput) })
  await act(async () => { await vi.advanceTimersByTimeAsync(59999) })
  expect(result.current.state.operation).toBe('starting')
  await act(async () => { await vi.advanceTimersByTimeAsync(1); await starting })
  expect(result.current.state.uncertainty).toBe('initiation')
  const key = result.current.state.intent!.idempotency_key
  await act(async () => deliver({ key: crypto.randomUUID(), outcome: ok(task) }))
  expect(adapter.acknowledge).not.toHaveBeenCalled()
  await act(async () => deliver({ key, outcome: ok(task) }))
  expect(result.current.state.task).toEqual(task)
  expect(api.getTaskStatus).toHaveBeenCalledOnce()
  expect(adapter.acknowledge).toHaveBeenCalledWith(key, task.task_id)
  unmount(); sessionStorage.clear()
})

it('restores a saved original request and does not create a replacement initiation', async () => {
  const intent = { idempotency_key: crypto.randomUUID(), input: apartmentInput }
  sessionStorage.setItem('homescout.apartment.initiation.v1', JSON.stringify(intent))
  const adapter = { initiate: vi.fn(), recover: vi.fn().mockResolvedValue(ok(task)), subscribe: vi.fn(() => vi.fn()), acknowledge: vi.fn(), disconnect: vi.fn() }
  const { result, unmount } = renderHook(() => useApartmentSearch({ adapter, api: statusApi() }))
  await act(async () => {})
  expect(adapter.recover).toHaveBeenCalledWith(intent, false)
  expect(adapter.initiate).not.toHaveBeenCalled()
  expect(result.current.state.task?.task_id).toBe(task.task_id)
  unmount(); sessionStorage.clear()
})

it('allows explicit authenticated resume after reload without a sign-in redirect loop', async () => {
  const intent = { idempotency_key: crypto.randomUUID(), input: apartmentInput }
  sessionStorage.setItem('homescout.apartment.initiation.v1', JSON.stringify(intent))
  const onUnauthenticated = vi.fn()
  const adapter = { initiate: vi.fn(), recover: vi.fn().mockResolvedValueOnce({ ok: false, error: { kind: 'unauthenticated', code: 'authentication_suspended' } }).mockResolvedValueOnce(ok(task)),
    subscribe: vi.fn(() => vi.fn()), acknowledge: vi.fn(), disconnect: vi.fn() }
  const { result, unmount } = renderHook(() => useApartmentSearch({ adapter, api: statusApi(), onUnauthenticated }))
  await act(async () => {})
  expect(result.current.state.uncertainty).toBe('initiation')
  expect(onUnauthenticated).not.toHaveBeenCalled()
  await act(async () => { await result.current.retryInitiation() })
  expect(adapter.recover).toHaveBeenLastCalledWith(intent, true)
  expect(result.current.state.task?.task_id).toBe(task.task_id)
  unmount(); sessionStorage.clear()
})

it('guards Start synchronously and reuses exact intent after a lost response', async () => {
  const pending = deferred<TaskOutcome<TaskReference>>()
  const adapter = { initiate: vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(ok(task)) }
  const api = statusApi()
  const { result } = renderHook(() => useApartmentSearch({ adapter, api, initiationTimeoutMs: 30 }))
  let starting!: Promise<void>
  act(() => { starting = result.current.start(apartmentInput); void result.current.start(apartmentInput) })
  expect(result.current.state.operation).toBe('starting')
  expect(adapter.initiate).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(30); await starting })
  expect(result.current.state.uncertainty).toBe('initiation')
  const first = adapter.initiate.mock.calls[0][0]
  await act(async () => { await result.current.retryInitiation() })
  expect(adapter.initiate.mock.calls[1][0]).toEqual(first)
  expect(result.current.state.task?.task_id).toBe(task.task_id)
  await act(async () => pending.resolve(ok({ ...task, state: 'failed' })))
  expect(result.current.state.task?.state).toBe('collecting')
})

it('does not overlap slow polls and rejects old active responses after cancellation', async () => {
  const poll = deferred<TaskOutcome<TaskReference>>()
  const api = statusApi()
  api.getTaskStatus.mockReturnValue(poll.promise)
  const { result, unmount } = renderHook(() => useApartmentSearch({ adapter: { initiate: vi.fn().mockResolvedValue(ok(task)) }, api }))
  await act(async () => { await result.current.start(apartmentInput) })
  expect(api.getTaskStatus).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
  expect(api.getTaskStatus).toHaveBeenCalledTimes(1)
  await act(async () => { await result.current.cancel() })
  expect(result.current.state.task?.state).toBe('cancelled')
  await act(async () => poll.resolve(ok(task)))
  expect(result.current.state.task?.state).toBe('cancelled')
  expect(result.current.state.occurrences[0].status).toBe('stopped')
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('reconciles already-ended cancellation to completion', async () => {
  const api = statusApi()
  api.cancelTask.mockResolvedValue({ ok: false, error: { kind: 'already_ended' } })
  const { result } = renderHook(() => useApartmentSearch({ adapter: { initiate: vi.fn().mockResolvedValue(ok(task)) }, api }))
  await act(async () => { await result.current.start(apartmentInput) })
  api.getTaskStatus.mockResolvedValue(ok({ ...task, state: 'completed', updated_at: '2026-12-07T12:00:00.000002Z' }))
  await act(async () => { await result.current.cancel() })
  expect(result.current.state.task?.state).toBe('completed')
  expect(result.current.canStart).toBe(true)
})

it('retains confirmed progress on poll failure and suspends on lost authentication', async () => {
  const api = statusApi()
  const unauth = vi.fn()
  const { result } = renderHook(() => useApartmentSearch({ adapter: { initiate: vi.fn().mockResolvedValue(ok(task)) }, api, onUnauthenticated: unauth }))
  await act(async () => { await result.current.start(apartmentInput) })
  api.getTaskStatus.mockResolvedValue({ ok: false, error: { kind: 'network' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  expect(result.current.state.task).toEqual(task)
  expect(result.current.state.updatesUnavailable).toBe(true)
  expect(result.current.rotationEligible).toBe(false)
  api.getTaskStatus.mockResolvedValue({ ok: false, error: { kind: 'unauthenticated' } })
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  expect(unauth).toHaveBeenCalledOnce()
  const calls = api.getTaskStatus.mock.calls.length
  await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
  expect(api.getTaskStatus).toHaveBeenCalledTimes(calls)
})

it('adopts an active-task conflict through status without another creation', async () => {
  const api = statusApi()
  const adapter = { initiate: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'active_task', taskId: task.task_id } }) }
  const { result } = renderHook(() => useApartmentSearch({ adapter, api }))
  await act(async () => { await result.current.start(apartmentInput) })
  expect(result.current.state.task).toEqual(task)
  expect(result.current.canCancel).toBe(true)
  expect(adapter.initiate).toHaveBeenCalledOnce()
})

it('recovers a lost cancellation response through polling without false confirmation', async () => {
  const api = statusApi()
  api.cancelTask.mockResolvedValue({ ok: false, error: { kind: 'timeout' } })
  const { result } = renderHook(() => useApartmentSearch({ adapter: { initiate: vi.fn().mockResolvedValue(ok(task)) }, api }))
  await act(async () => { await result.current.start(apartmentInput); await result.current.cancel() })
  expect(result.current.state.task?.state).toBe('collecting')
  expect(result.current.canCancel).toBe(true)
  api.getTaskStatus.mockResolvedValue(ok({ ...task, state: 'cancelled', updated_at: '2026-12-07T12:00:00.000002Z' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  expect(result.current.state.task?.state).toBe('cancelled')
  expect(result.current.state.uncertainty).toBeNull()
})

it('bounds equal-timestamp reconciliation and preserves confirmed history', async () => {
  const api = statusApi()
  api.getTaskStatus.mockResolvedValue(ok({ ...task, stage: 'Conflicting stage' }))
  const { result } = renderHook(() => useApartmentSearch({ adapter: { initiate: vi.fn().mockResolvedValue(ok(task)) }, api }))
  await act(async () => { await result.current.start(apartmentInput) })
  expect(api.getTaskStatus).toHaveBeenCalledTimes(2)
  expect(result.current.state.task).toEqual(task)
  expect(result.current.state.occurrences).toHaveLength(1)
  expect(result.current.state.updatesUnavailable).toBe(true)
})

it('displays correlated UI actions without completing the HTTP task and clears terminal recovery intent', async () => {
  sessionStorage.clear()
  const bridge = browserBridge()
  const { result, unmount } = renderHook(() => useApartmentSearch({ adapter: bridge.adapter, api: statusApi() }))
  let starting!: Promise<void>
  act(() => { starting = result.current.start(apartmentInput) })
  const key = result.current.state.intent!.idempotency_key
  await act(async () => { bridge.ports[0].message({ protocol_version: 1, kind: 'confirmation', key, outcome: ok(task) }); await starting })
  const delivery = { protocol_version: 1, kind: 'ui_action', key, task_id: task.task_id, ss_id: crypto.randomUUID(), status: 'executed' }
  await act(async () => bridge.ports[0].message({ ...delivery, task_id: crypto.randomUUID() }))
  expect(result.current.uiAction).toBeNull()
  await act(async () => bridge.ports[0].message(delivery))
  expect(result.current.uiAction?.status).toBe('executed')
  expect(result.current.state.task).toEqual(task)
  await act(async () => bridge.ports[0].message({ ...delivery, status: 'failed', terminal: true, reason: 'TASK_FAILED' }))
  expect(sessionStorage.getItem('homescout.apartment.initiation.v1')).toBeNull()
  expect(result.current.state.task?.state).toBe('collecting')
  unmount()
})

it('records live screenshot/action turns for adapters that provide subscriptions without recovery', async () => {
  let captureListener!: NonNullable<Parameters<NonNullable<import('@/features/apartment-search/types/task').ExtensionInitiationAdapter['subscribeCapture']>>[0]>
  let actionListener!: NonNullable<Parameters<NonNullable<import('@/features/apartment-search/types/task').ExtensionInitiationAdapter['subscribeAction']>>[0]>
  const adapter = { initiate: async () => ok(task), subscribeCapture: vi.fn(listener => { captureListener = listener; return vi.fn() }),
    subscribeAction: vi.fn(listener => { actionListener = listener; return vi.fn() }) }
  const { result, unmount } = renderHook(() => useApartmentSearch({ adapter, api: statusApi() }))
  await act(async () => { await result.current.start(apartmentInput) })
  const key = result.current.state.intent!.idempotency_key, ss_id = crypto.randomUUID()
  await act(async () => {
    captureListener({ protocol_version: 1, kind: 'capture', key, record: { task_id: task.task_id, ss_id, status: 'completed', target_site: 'https://www.apartments.com/', compact_element_map_file: 'step.json' } })
    actionListener({ protocol_version: 1, kind: 'ui_action', key, task_id: task.task_id, ss_id, status: 'executed',
      action: { type: 'action', task_id: task.task_id, ss_id, action: 'click', element_id: 12, input_ss_ids: [ss_id] } })
  })
  expect(result.current.uiAgentTrace.steps).toHaveLength(1)
  expect(result.current.uiAgentTrace.step?.delivery?.action?.element_id).toBe(12)
  expect(result.current.uiAgentTrace.inputIds).toEqual([ss_id])
  unmount()
})
