import { ExtensionBoundaryError, recordSchema, type InitiationRecord } from '../../frontend/src/features/apartment-search/types/extensionProtocol'
import type { StartTaskRequest } from '../../frontend/src/features/apartment-search/types/task'

export const RECORD_PREFIX = 'initiation:'
export type Requester = { origin: string; tabId: number; documentId: string; port: chrome.runtime.Port }
export function log(event: string, key: string, fields: Record<string, unknown> = {}, level: 'info' | 'warn' | 'error' = 'info') {
  console[level](JSON.stringify({ event: `apartment.extension.${event}`, idempotency_key: key, ...fields }))
}

/** One worker-owned writer. Network operations never run inside this queue. */
export function createInitiationLedger(storage: chrome.storage.StorageArea) {
  let queue: Promise<unknown> = Promise.resolve()
  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work)
    queue = result.catch(() => undefined)
    return result
  }
  async function read(key: string) {
    const item = (await storage.get(RECORD_PREFIX + key))[RECORD_PREFIX + key]
    if (item === undefined) return null
    const parsed = recordSchema.safeParse(item)
    if (!parsed.success || parsed.data.intent.idempotency_key !== key) throw new ExtensionBoundaryError('invalid_record', 'storage')
    return parsed.data
  }
  async function write(record: InitiationRecord) {
    const key = record.intent.idempotency_key
    const checked = recordSchema.parse(record)
    try { await storage.set({ [RECORD_PREFIX + key]: checked }) }
    catch {
      // Some API failures have an ambiguous write outcome. Only exact readback counts.
      const saved = await read(key)
      if (JSON.stringify(saved) !== JSON.stringify(checked)) throw new ExtensionBoundaryError('storage_failed', 'storage')
    }
    log('record_committed', key, { phase: record.phase, task_id: record.reference?.task_id, received: record.received, submissions: record.submissions, deliveries: record.deliveries })
    return checked
  }
  return {
    get: (key: string) => serialize(() => read(key)),
    all: () => serialize(async () => {
      const raw = await storage.get(null)
      return Object.entries(raw).filter(([key]) => key.startsWith(RECORD_PREFIX)).map(([key, value]) => {
        const parsed = recordSchema.safeParse(value)
        if (!parsed.success || RECORD_PREFIX + parsed.data.intent.idempotency_key !== key) throw new ExtensionBoundaryError('invalid_record', 'storage')
        return parsed.data
      })
    }),
    accept: (intent: StartTaskRequest, sender: Requester) => serialize(async () => {
      const existing = await read(intent.idempotency_key)
      if (existing) {
        if (existing.origin !== sender.origin || existing.tabId !== sender.tabId) throw new ExtensionBoundaryError('requester_mismatch', 'intake')
        if (JSON.stringify(existing.intent) !== JSON.stringify(intent)) throw new ExtensionBoundaryError('idempotency_key_reused', 'intake')
        return existing
      }
      return write({ intent, origin: sender.origin, tabId: sender.tabId, phase: 'accepted', reference: null, received: false, outcome: null,
        submissions: 0, deliveries: 0, nextDue: Date.now() + 60000, recovery: 'active' })
    }),
    update: (key: string, change: (record: InitiationRecord) => InitiationRecord) => serialize(async () => {
      const record = await read(key)
      if (!record) throw new ExtensionBoundaryError('record_not_found', 'storage')
      const next = change(record)
      if (JSON.stringify(next.intent) !== JSON.stringify(record.intent) || next.origin !== record.origin || next.tabId !== record.tabId) throw new ExtensionBoundaryError('immutable_record', 'storage')
      return write(next)
    }),
  }
}
