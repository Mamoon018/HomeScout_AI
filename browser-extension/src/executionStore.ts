import type { CaptureRecord } from '../../frontend/src/features/apartment-search/types/extensionProtocol'
import type { TaskInputSnapshot } from '../../frontend/src/features/apartment-search/types/task'
import type { ScreenshotElements } from './annotatedScreenshot'
import type { DeliveryRecord } from '../../frontend/src/features/apartment-search/types/actionProtocol'
import { initialWorkflow, workflowInput, type WorkflowState, type ListingOutcome } from './queueDiscovery'

export type ExecutionInput = { task_id: string; key: string; origin: string; frontend_tab_id: number; input: TaskInputSnapshot }
export type CaptureIdentity = { captureId: string; url: string; timeOrigin: number; executionContextId?: number }
export type StoredCapture = CaptureRecord & { compact_element_map?: Blob; capture_identity?: CaptureIdentity; workflow?: ReturnType<typeof workflowInput>; listing_links?: import('./queueDiscovery').ListingLink[]; page_loading?: boolean; filter_signature?: string }
export type InputAcceptance = 'stored' | 'existing' | 'conflict'
export type ExecutionStore = ReturnType<typeof createExecutionStore>

/** Upgrade persisted task state without discarding captures or collected artifacts. */
function withoutQueueMetadata(value: Record<string, unknown>) {
  const { filter_revision, queue_version, ...current } = value
  void filter_revision; void queue_version
  for (const field of ['queue_receipt', 'queue_ack', 'data_ack']) {
    const nested = current[field]
    if (nested && typeof nested === 'object') {
      const { filter_revision, queue_version, ...receipt } = nested as Record<string, unknown>
      void filter_revision; void queue_version
      current[field] = receipt
    }
  }
  return current
}

/** Durable production stores. Receipt inputs and screenshot/map records are separate. */
export function createExecutionStore(factory: IDBFactory = indexedDB, name = 'homescout-apartment-execution') {
  let connection: Promise<IDBDatabase> | undefined
  function open() {
    return connection ??= new Promise((resolve, reject) => {
      const request = factory.open(name, 4)
      request.onupgradeneeded = event => {
        if (!request.result.objectStoreNames.contains('task_inputs')) request.result.createObjectStore('task_inputs', { keyPath: 'task_id' })
        if (!request.result.objectStoreNames.contains('captures')) request.result.createObjectStore('captures', { keyPath: 'task_id' })
        if (!request.result.objectStoreNames.contains('deliveries')) request.result.createObjectStore('deliveries', { keyPath: ['task_id', 'ss_id'] })
        if (!request.result.objectStoreNames.contains('workflows')) request.result.createObjectStore('workflows', { keyPath: 'task_id' })
        if (!request.result.objectStoreNames.contains('listing_data')) request.result.createObjectStore('listing_data', { keyPath: ['task_id', 'url'] })
        if (event.oldVersion < 4) {
          for (const name of ['workflows', 'captures']) {
            const cursor = request.transaction!.objectStore(name).openCursor()
            cursor.onsuccess = () => {
              const entry = cursor.result
              if (!entry) return
              if (name === 'workflows') entry.update(withoutQueueMetadata(entry.value))
              else if (entry.value.workflow) entry.update({ ...entry.value, workflow: withoutQueueMetadata(entry.value.workflow) })
              entry.continue()
            }
          }
        }
      }
      request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); connection = undefined }; resolve(request.result) }
      request.onerror = () => { connection = undefined; reject(request.error) }
      request.onblocked = () => { connection = undefined; reject(new Error('Execution database upgrade blocked')) }
    })
  }
  async function transaction<T>(storeName: string, mode: IDBTransactionMode, work: (store: IDBObjectStore, result: (value: T) => void, fail: (error: unknown) => void) => void): Promise<T> {
    const db = await open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode, { durability: 'strict' })
      let value: T
      let failure: unknown
      tx.oncomplete = () => resolve(value)
      tx.onerror = tx.onabort = () => reject(failure ?? tx.error ?? new Error('Execution storage transaction aborted'))
      try { work(tx.objectStore(storeName), next => { value = next }, error => { failure = error; tx.abort() }) } catch (error) { tx.abort(); reject(error) }
    })
  }
  const get = <T>(store: string, id: IDBValidKey) => transaction<T | undefined>(store, 'readonly', (s, result) => { const r = s.get(id); r.onsuccess = () => result(r.result) })
  return {
    getInput: (id: string) => get<ExecutionInput>('task_inputs', id),
    getWorkflow: (id: string) => get<WorkflowState>('workflows', id),
    updateWorkflow: (id: string, change: (state: WorkflowState) => WorkflowState) =>
      transaction<WorkflowState>('workflows', 'readwrite', (s, result, fail) => {
        const request = s.get(id)
        request.onsuccess = () => {
          try { const state = change(request.result ?? initialWorkflow(id)); s.put(state); result(state) }
          catch (error) { fail(error) }
        }
      }),
    async saveListing(task_id: string, outcome: ListingOutcome) {
      const db = await open()
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['workflows', 'listing_data'], 'readwrite', { durability: 'strict' })
        tx.oncomplete = () => resolve()
        tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Listing save rejected: task stopped'))
        const request = tx.objectStore('workflows').get(task_id)
        request.onsuccess = () => {
          if (request.result?.phase !== 'collecting') { tx.abort(); return }
          tx.objectStore('listing_data').put({ task_id, ...outcome })
        }
      })
    },
    releaseListings: (id: string) => transaction<void>('listing_data', 'readwrite', s => { s.delete(IDBKeyRange.bound([id, ''], [id, '\uffff'])) }),
    getListings: (taskId: string) => transaction<ListingOutcome[]>('listing_data', 'readonly', (s, result) => {
      const request = s.getAll(IDBKeyRange.bound([taskId, ''], [taskId, '\uffff']))
      request.onsuccess = () => result(request.result.map(({ task_id: id, ...outcome }: ListingOutcome & { task_id: string }) => { void id; return outcome }))
    }),
    getCapture: (id: string) => get<StoredCapture>('captures', id),
    allInputs: () => transaction<ExecutionInput[]>('task_inputs', 'readonly', (s, result) => { const r = s.getAll(); r.onsuccess = () => result(r.result) }),
    async acceptInput(input: ExecutionInput) {
      // The compare and write share one transaction, including duplicate receipts.
      return transaction<InputAcceptance>('task_inputs', 'readwrite', (s, result) => {
        const request = s.get(input.task_id)
        request.onsuccess = () => {
          const previous = request.result as ExecutionInput | undefined
          if (previous && JSON.stringify(previous) !== JSON.stringify(input)) { result('conflict'); return }
          if (!previous) s.put(input)
          result(previous ? 'existing' : 'stored')
        }
      })
    },
    saveCapture: (record: StoredCapture) => transaction<void>('captures', 'readwrite', s => { s.put(record) }),
    getDelivery: (taskId: string, ssId: string) => get<DeliveryRecord>('deliveries', [taskId, ssId]),
    allDeliveries: () => transaction<DeliveryRecord[]>('deliveries', 'readonly', (s, result) => { const r = s.getAll(); r.onsuccess = () => result(r.result) }),
    updateDelivery: (identity: { task_id: string; ss_id: string }, update: Partial<DeliveryRecord>) =>
      transaction<DeliveryRecord>('deliveries', 'readwrite', (s, result) => {
        const request = s.get([identity.task_id, identity.ss_id])
        request.onsuccess = () => {
          const previous = request.result as DeliveryRecord | undefined
          const next = { attempts: 0, acknowledged: false, nextDue: 0, ...previous, ...update, task_id: identity.task_id, ss_id: identity.ss_id }
          s.put(next); result(next)
        }
      }),
    async releasePayload(taskId: string) {
      return transaction<void>('captures', 'readwrite', s => {
        const request = s.get(taskId)
        request.onsuccess = () => {
          const record = request.result as StoredCapture | undefined
          if (record) s.put({ ...record, annotated_screenshot: undefined, compact_element_map: undefined })
        }
      })
    },
    async deleteTask(taskId: string) {
      const db = await open()
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['task_inputs', 'captures', 'deliveries', 'workflows', 'listing_data'], 'readwrite', { durability: 'strict' })
        tx.oncomplete = () => resolve()
        tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Task cleanup aborted'))
        tx.objectStore('task_inputs').delete(taskId)
        tx.objectStore('captures').delete(taskId)
        tx.objectStore('workflows').delete(taskId)
        tx.objectStore('listing_data').delete(IDBKeyRange.bound([taskId, ''], [taskId, '\uffff']))
        const cursor = tx.objectStore('deliveries').openCursor()
        cursor.onsuccess = () => { const entry = cursor.result; if (entry) { if (entry.value.task_id === taskId) entry.delete(); entry.continue() } }
      })
    },
    async close() { (await connection)?.close(); connection = undefined },
  }
}

export function compactMapFile(elements: ScreenshotElements, record: CaptureRecord) {
  // Same PageController payload and file wrapper used by the testing extension.
  return new Blob([JSON.stringify({
    task_id: record.task_id, ss_id: record.ss_id, pageUrl: elements.url,
    screenshotFile: `${record.ss_id}.png`, format: 'PageController.getBrowserState', scope: elements.scope, data: elements,
  }, null, 2)], { type: 'application/json' })
}

export function captureForFrontend(record: StoredCapture): CaptureRecord {
  const { compact_element_map: file, capture_identity: identity, workflow, listing_links, page_loading, filter_signature, ...display } = record
  void file; void identity; void workflow; void listing_links; void page_loading; void filter_signature
  return display
}
