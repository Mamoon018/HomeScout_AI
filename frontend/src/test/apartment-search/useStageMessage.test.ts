import { act, renderHook } from '@testing-library/react'
import { useStageMessage } from '@/features/apartment-search/hooks/useStageMessage'
import { selectNextMessage, STAGE_MESSAGES } from '@/features/apartment-search/utils/stageMessages'

it('excludes the current index and handles singleton lists', () => {
  for (let index = 0; index < 3; index++) expect(selectNextMessage(STAGE_MESSAGES['Collecting listings'], index)).not.toBe(index)
  expect(selectNextMessage(['Only'], 0)).toBe(0)
})

it('rotates every five seconds, preserves cadence on repeated snapshots, and cleans up', async () => {
  vi.useFakeTimers()
  const select = vi.fn().mockReturnValue(1)
  const options = { taskId: 'task', occurrence: 0, stage: 'Collecting listings', eligible: true, select }
  const { result, rerender, unmount } = renderHook((props) => useStageMessage(props), { initialProps: options })
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  rerender({ ...options })
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(result.current).toBe(STAGE_MESSAGES['Collecting listings'][1])
  rerender({ ...options, eligible: false })
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  expect(select).toHaveBeenCalledOnce()
  rerender({ ...options, occurrence: 1 })
  expect(result.current).toBe(STAGE_MESSAGES['Collecting listings'][0])
  unmount()
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})
