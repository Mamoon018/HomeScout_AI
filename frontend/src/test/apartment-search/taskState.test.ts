import { apartmentTaskBody as task } from '@/mocks/fixtures/apartmentTaskBodies'
import { compareSnapshot, initialTaskState, taskReducer } from '@/features/apartment-search/utils/taskState'

it('retains precision and rejects conflicting or obsolete snapshots before stage changes', () => {
  expect(compareSnapshot(task, { ...task, updated_at: '2026-12-07T12:00:00.000000Z' })).toBe('obsolete')
  expect(compareSnapshot(task, { ...task, stage: 'Other' })).toBe('inconsistent')
  expect(compareSnapshot({ ...task, state: 'cancelled' }, { ...task, updated_at: '2026-12-07T12:00:00.000002Z' })).toBe('obsolete')
})

it('tracks occurrences, ignores repeats/null, and interrupts same-stage failures', () => {
  let state = taskReducer(initialTaskState, { type: 'snapshot', snapshot: task })
  state = taskReducer(state, { type: 'snapshot', snapshot: task })
  expect(state.occurrences).toHaveLength(1)
  const next = (stage: string | null, micro: number, status: typeof state.task = null) => {
    state = taskReducer(state, { type: 'snapshot', snapshot: { ...task, ...status, stage, updated_at: `2026-12-07T12:00:00.00000${micro}Z` } })
  }
  next(null, 2)
  expect(state.occurrences[0].status).toBe('current')
  next('Analyzing listings', 3)
  next(task.stage, 4)
  expect(state.occurrences.map((entry) => entry.key)).toEqual([0, 1, 2])
  expect(state.occurrences[0].status).toBe('completed')
  next(task.stage, 5, { ...task, state: 'failed' })
  expect(state.occurrences.at(-1)?.status).toBe('interrupted')
})

it('completes the final occurrence when stage is unchanged', () => {
  const state = taskReducer(initialTaskState, { type: 'snapshot', snapshot: task })
  const ended = taskReducer(state, { type: 'snapshot', snapshot: { ...task, state: 'completed', updated_at: '2026-12-07T12:00:00.000002Z' } })
  expect(ended.occurrences[0].status).toBe('completed')
})
