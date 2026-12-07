import { act, renderHook } from '@testing-library/react'
import { useTaskPolling } from '@/features/apartment-search/hooks/useTaskPolling'
import { apartmentTaskBody as task } from '@/mocks/fixtures/apartmentTaskBodies'
import type { TaskOutcome, TaskReference } from '@/features/apartment-search/types/task'

beforeEach(() => vi.useFakeTimers())
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it('coalesces resume triggers with pending status and skips hidden ticks', async () => {
  let release!: (value: TaskOutcome<TaskReference>) => void
  const pending = new Promise<TaskOutcome<TaskReference>>((resolve) => { release = resolve })
  const getStatus = vi.fn().mockReturnValueOnce(pending).mockResolvedValue({ ok: true, value: task })
  const onResult = vi.fn()
  const visibility = vi.spyOn(document, 'visibilityState', 'get')
  const { unmount } = renderHook(() => useTaskPolling({ target: { taskId: task.task_id, generation: 1 }, enabled: true, getStatus, onResult }))
  act(() => { window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')) })
  expect(getStatus).toHaveBeenCalledOnce()
  await act(async () => release({ ok: true, value: task }))
  visibility.mockReturnValue('hidden')
  act(() => document.dispatchEvent(new Event('visibilitychange')))
  await act(async () => { await vi.advanceTimersByTimeAsync(20000) })
  expect(getStatus).toHaveBeenCalledOnce()
  visibility.mockReturnValue('visible')
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('online')) })
  expect(getStatus).toHaveBeenCalledTimes(2)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('makes a late status response harmless after unmount', async () => {
  let release!: (value: TaskOutcome<TaskReference>) => void
  const onResult = vi.fn()
  const getStatus = vi.fn().mockReturnValue(new Promise<TaskOutcome<TaskReference>>((resolve) => { release = resolve }))
  const { unmount } = renderHook(() => useTaskPolling({ target: { taskId: task.task_id, generation: 1 }, enabled: true, getStatus, onResult }))
  unmount()
  await act(async () => release({ ok: true, value: task }))
  expect(onResult).not.toHaveBeenCalled()
})
