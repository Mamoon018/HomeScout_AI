import type { ExecutionInput, ExecutionStore, StoredCapture } from '../../../../browser-extension/src/executionStore'

/** Deterministic service-worker fixture; real IndexedDB is covered by the browser check. */
export function executionStoreFixture(): ExecutionStore {
  const inputs = new Map<string, ExecutionInput>()
  const captures = new Map<string, StoredCapture>()
  return {
    getInput: vi.fn(async id => inputs.get(id)),
    getCapture: vi.fn(async id => captures.get(id)),
    allInputs: vi.fn(async () => [...inputs.values()]),
    acceptInput: vi.fn(async input => {
      const previous = inputs.get(input.task_id)
      if (previous && JSON.stringify(previous) !== JSON.stringify(input)) return 'conflict'
      if (previous) return 'existing'
      inputs.set(input.task_id, input); return 'stored'
    }),
    saveCapture: vi.fn(async record => { captures.set(record.task_id, { ...record }) }),
    close: async () => {},
  }
}
