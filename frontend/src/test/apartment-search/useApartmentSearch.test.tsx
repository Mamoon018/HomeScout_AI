import { act, renderHook } from '@testing-library/react'
import { useApartmentSearch } from '@/features/apartment-search/hooks/useApartmentSearch'
import { apartmentInput, apartmentTaskBody as task } from '@/mocks/fixtures/apartmentTaskBodies'
import type { TaskOutcome, TaskReference } from '@/features/apartment-search/types/task'

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
const ok = (value: TaskReference): TaskOutcome<TaskReference> => ({ ok: true, value })
const statusApi = () => ({ getTaskStatus: vi.fn().mockResolvedValue(ok(task)), cancelTask: vi.fn().mockResolvedValue(ok({ ...task, state: 'cancelled', updated_at: '2026-12-07T12:00:00.000002Z' })) })

beforeEach(() => vi.useFakeTimers())
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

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
