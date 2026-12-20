import { ExtensionBoundaryError, recordSchema, type InitiationRecord } from '../../frontend/src/features/apartment-search/types/extensionProtocol'
import type { TaskReservation } from '../../frontend/src/features/apartment-search/types/task'

export const RECORD_PREFIX = 'initiation:'
export type Requester = { origin: string; tabId: number; documentId: string; port: chrome.runtime.Port }
const communicationMessages: Record<string, string> = {
  frontend_task_start_received: 'Extension received a start-task request from the frontend.',
  frontend_task_recovery_requested: 'Frontend asked the extension to recover an existing start-task request.',
  frontend_connection_registered_for_task: 'Extension associated this task request with the originating frontend tab.',
  initiation_record_saved_in_session_storage: 'Extension saved initiation/recovery state in Chrome session storage; this alone does not confirm backend task creation.',
  backend_task_creation_request_sending: 'Extension is sending the task-creation POST to the backend API.',
  backend_task_creation_http_response_received: 'Extension received an HTTP response to the task-creation request; task identity still needs validation.',
  backend_task_creation_request_timed_out: 'Extension timed out waiting for the backend; the task may have been created.',
  backend_task_creation_network_failed: 'Extension could not finish the backend request because of a network error; task creation is uncertain.',
  backend_task_creation_response_validated: 'Extension validated the backend task ID and status returned with HTTP 202.',
  backend_task_creation_response_invalid: 'Backend response did not contain a valid task reference with HTTP 202.',
  backend_task_creation_outcome_unknown: 'Extension could not confirm whether the backend created the task.',
  backend_task_creation_rejected: 'Backend rejected the task-creation request; see the reason field.',
  backend_task_creation_requires_sign_in: 'Backend authentication is required before task creation can be confirmed.',
  backend_task_reference_saved_in_session_storage: 'Extension saved the validated backend task reference before notifying the frontend.',
  backend_session_refresh_request_sending: 'Extension is asking the backend to refresh the expired sign-in session.',
  backend_session_refresh_http_response_received: 'Extension received an HTTP response to its session-refresh request.',
  backend_session_refresh_request_timed_out: 'Extension timed out waiting for session refresh.',
  backend_session_refresh_network_failed: 'Extension could not finish session refresh because of a network error.',
  frontend_task_confirmation_sent: 'Extension sent the confirmed task reference to the frontend; receipt is not yet acknowledged by this event.',
  frontend_task_failure_sent: 'Extension sent a task-initiation error or unconfirmed outcome to the frontend; see the reason field.',
  frontend_task_outcome_send_failed: 'Extension could not send the task outcome because the frontend connection failed.',
  frontend_task_outcome_pending_no_connection: 'Task outcome is available, but its frontend connection is unavailable.',
  frontend_task_id_receipt_received: 'Extension received and matched the frontend acknowledgement of the task ID.',
  frontend_task_inputs_saved_in_indexeddb: 'Extension saved the requirements and target site against the task ID in IndexedDB.',
  frontend_task_id_receipt_saved: 'Extension saved that the frontend acknowledged the task ID.',
  frontend_task_id_receipt_already_saved: 'Extension validated a repeated task-ID receipt and reused the saved acknowledgement without another write.',
  frontend_task_retry_accepted: 'Extension accepted an explicit frontend retry and reset the bounded recovery cycle.',
  backend_task_creation_unconfirmed_after_worker_restart: 'A previous worker stopped before backend task creation was confirmed; the saved request remains recoverable.',
  frontend_capture_record_sent: 'Extension sent the stored capture status/image and map filename to the frontend.',
  frontend_capture_record_send_failed: 'Extension could not send the capture record because the frontend connection failed.',
  frontend_capture_record_pending_no_connection: 'Capture record is stored, but its frontend connection is unavailable.',
  extension_initiation_failed: 'Extension could not process task initiation or recovery; see the stage and code fields.',
}
export function log(event: string, key: string, fields: Record<string, unknown> = {}, level: 'info' | 'warn' | 'error' = 'info') {
  console[level](JSON.stringify({ event: `apartment.extension.${event}`, timestamp: new Date().toISOString(), trace_id: fields.task_id ?? key,
    ...(communicationMessages[event] ? { message: communicationMessages[event] } : {}), ...(key !== fields.task_id ? { idempotency_key: key } : {}), ...fields }))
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
    log('initiation_record_saved_in_session_storage', key, { phase: record.phase, task_id: record.reference?.task_id, frontend_task_id_receipt_saved: record.received, backend_creation_attempts: record.submissions, confirmation_delivery_attempts: record.deliveries })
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
    accept: (intent: TaskReservation, sender: Requester) => serialize(async () => {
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
      const checked = recordSchema.parse(next)
      if (JSON.stringify(checked) === JSON.stringify(record)) return record
      return write(checked)
    }),
  }
}
