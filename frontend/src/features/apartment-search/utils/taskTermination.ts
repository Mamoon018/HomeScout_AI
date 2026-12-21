import { isTerminal, type TaskState } from '../types/task'

/** Backend terminal state takes precedence over stale extension progress text. */
export function taskTerminationReason(state?: TaskState): string | undefined {
  if (!state || !isTerminal(state)) return undefined
  const reasons = {
    stalled: 'Search stalled because its time limit was exceeded.',
    cancelled: 'Search cancelled.', failed: 'Search failed.', completed: 'Search completed.',
  }
  return reasons[state as keyof typeof reasons]
}
