import { isTerminal, type InitiationIntent, type StageOccurrence, type TaskFailure, type TaskReference, type TaskUiState } from '@/features/apartment-search/types/task'

export const initialTaskState: TaskUiState = { intent: null, task: null, operation: 'idle', uncertainty: null, error: null, updatesUnavailable: false, occurrences: [], nextOccurrence: 0 }
export type TaskAction =
  | { type: 'start'; intent: InitiationIntent }
  | { type: 'retry' }
  | { type: 'cancelling' }
  | { type: 'snapshot'; snapshot: TaskReference }
  | { type: 'failure'; error: TaskFailure; uncertainty?: 'initiation' | 'cancellation' }
  | { type: 'updates'; unavailable: boolean }
  | { type: 'settled' }

export type Acceptance = 'accept' | 'same' | 'obsolete' | 'inconsistent'

/** Call before comparing stages; canonical strings retain six-digit precision. */
export function compareSnapshot(current: TaskReference | null, incoming: TaskReference): Acceptance {
  if (!current) return 'accept'
  if (current.task_id !== incoming.task_id) return 'obsolete'
  if (isTerminal(current.state) && !isTerminal(incoming.state)) return 'obsolete'
  if (incoming.updated_at < current.updated_at) return 'obsolete'
  if (incoming.updated_at === current.updated_at) return current.state === incoming.state && current.stage === incoming.stage ? 'same' : 'inconsistent'
  // A terminal outcome is immutable for a tracked task.
  if (isTerminal(current.state) && current.state !== incoming.state) return 'inconsistent'
  return 'accept'
}

/** Only this reducer owns lifecycle and observed stage occurrences. */
export function taskReducer(state: TaskUiState, action: TaskAction): TaskUiState {
  switch (action.type) {
    case 'start': return { ...initialTaskState, intent: action.intent, operation: 'starting' }
    case 'retry': return { ...state, operation: 'starting', error: null }
    case 'cancelling': return { ...state, operation: 'cancelling', uncertainty: null, error: null }
    case 'failure': return { ...state, operation: action.uncertainty ? 'uncertain' : 'idle', uncertainty: action.uncertainty ?? null, error: action.error }
    case 'updates': return { ...state, updatesUnavailable: action.unavailable }
    case 'settled': return { ...state, operation: 'idle', uncertainty: null, error: null }
    case 'snapshot': {
      const task = action.snapshot
      if (compareSnapshot(state.task, task) === 'obsolete' || compareSnapshot(state.task, task) === 'inconsistent') return state
      let occurrences = state.occurrences
      let nextOccurrence = state.nextOccurrence
      const last = occurrences.at(-1)
      if (task.stage !== null && last?.stage !== task.stage) {
        occurrences = occurrences.map((entry, index) => index === occurrences.length - 1 ? { ...entry, status: 'completed' as const } : entry)
        occurrences = [...occurrences, { key: nextOccurrence++, stage: task.stage, status: 'current' }]
      }
      if (isTerminal(task.state)) {
        const status: StageOccurrence['status'] = task.state === 'completed' ? 'completed' : task.state === 'cancelled' ? 'stopped' : 'interrupted'
        occurrences = occurrences.map((entry, index) => index === occurrences.length - 1 ? { ...entry, status } : entry)
      }
      return { ...state, task, occurrences, nextOccurrence, updatesUnavailable: false,
        operation: isTerminal(task.state) || state.operation === 'starting' || state.uncertainty === 'initiation' ? 'idle' : state.operation,
        uncertainty: isTerminal(task.state) || state.uncertainty === 'initiation' ? null : state.uncertainty, error: null }
    }
  }
}
