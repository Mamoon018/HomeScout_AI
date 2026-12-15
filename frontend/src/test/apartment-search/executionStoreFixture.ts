import type { ExecutionInput, ExecutionStore, StoredCapture } from '../../../../browser-extension/src/executionStore'
import type { DeliveryRecord } from '../../features/apartment-search/types/actionProtocol'

/** Deterministic service-worker fixture; real IndexedDB is covered by the browser check. */
export function executionStoreFixture(): ExecutionStore {
  const inputs = new Map<string, ExecutionInput>()
  const captures = new Map<string, StoredCapture>()
  const deliveries = new Map<string, DeliveryRecord>()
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
    getDelivery: vi.fn(async (id, ss) => deliveries.get(id + ':' + ss)),
    allDeliveries: vi.fn(async () => [...deliveries.values()]),
    updateDelivery: vi.fn(async (identity, update) => {
      const key = identity.task_id + ':' + identity.ss_id
      const next = { attempts: 0, acknowledged: false, nextDue: 0, ...deliveries.get(key), ...update, task_id: identity.task_id, ss_id: identity.ss_id }
      deliveries.set(key, next); return next
    }),
    releasePayload: vi.fn(async id => { const record = captures.get(id); if (record) captures.set(id, { ...record, annotated_screenshot: undefined, compact_element_map: undefined }) }),
    deleteTask: vi.fn(async id => { inputs.delete(id); captures.delete(id); for (const [key, record] of deliveries) if (record.task_id === id) deliveries.delete(key) }),
    close: async () => {},
  }
}
