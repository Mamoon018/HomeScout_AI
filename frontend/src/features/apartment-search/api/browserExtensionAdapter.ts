/// <reference types="chrome" />
import { confirmationSchema, captureDeliverySchema, captureErrorSchema, type CaptureDelivery } from '../types/extensionProtocol'
import type { ConfirmationDelivery, ExtensionInitiationAdapter, InitiationIntent, TaskOutcome, TaskReference } from '../types/task'
import { actionDeliverySchema, type ActionDelivery } from '../types/actionProtocol'

/** A port is a delivery channel, never task ownership or proof of creation. */
export function createBrowserExtensionAdapter(extensionId: string, runtime = globalThis.chrome?.runtime): ExtensionInitiationAdapter {
  let port: chrome.runtime.Port | null = null
  const listeners = new Set<(delivery: ConfirmationDelivery) => void>()
  const captureListeners = new Set<(delivery: CaptureDelivery) => void>()
  const actionListeners = new Set<(delivery: ActionDelivery) => void>()
  const captureErrorListeners = new Set<(delivery: { key: string; task_id: string; error: string }) => void>()
  const pending = new Map<string, { resolve: (outcome: TaskOutcome<TaskReference>) => void; timer: ReturnType<typeof setTimeout> }>()
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let lastIntent: InitiationIntent | null = null
  let disposed = false
  let reconnects = 0
  const unavailable: TaskOutcome<TaskReference> = { ok: false, error: { kind: 'extension_unavailable' } }

  function settle(key: string, outcome: TaskOutcome<TaskReference>) {
    const waiting = pending.get(key)
    if (waiting) { clearTimeout(waiting.timer); pending.delete(key); waiting.resolve(outcome) }
  }
  function connect() {
    if (port) return port
    if (!runtime?.connect || !/^[a-p]{32}$/.test(extensionId)) throw new Error('extension_unavailable')
    disposed = false
    const connected = runtime.connect(extensionId, { name: 'apartment-initiation-v1' })
    port = connected
    connected.onMessage.addListener(raw => {
      if (port !== connected) return
      const action = actionDeliverySchema.safeParse(raw)
      if (action.success) {
        if (action.data.key === lastIntent?.idempotency_key) {
          for (const listener of actionListeners) listener(action.data)
          if (action.data.terminal) lastIntent = null
        }
        return
      }
      const captureError = captureErrorSchema.safeParse(raw)
      if (captureError.success) {
        if (captureError.data.key === lastIntent?.idempotency_key) for (const listener of captureErrorListeners) listener(captureError.data)
        return
      }
      const capture = captureDeliverySchema.safeParse(raw)
      if (capture.success) {
        if (capture.data.key === lastIntent?.idempotency_key) for (const listener of captureListeners) listener(capture.data)
        return
      }
      const parsed = confirmationSchema.safeParse(raw)
      if (!parsed.success) {
        if (lastIntent) settle(lastIntent.idempotency_key, { ok: false, error: { kind: 'invalid_response' } })
        return
      }
      const delivery = parsed.data
      if (delivery.key !== lastIntent?.idempotency_key) return
      reconnects = 0
      settle(delivery.key, delivery.outcome)
      for (const listener of listeners) listener(delivery)
    })
    connected.onDisconnect.addListener(() => {
      // Reading lastError prevents Chrome's unchecked runtime error warning.
      void runtime.lastError
      if (port !== connected) return
      port = null
      for (const key of pending.keys()) settle(key, unavailable)
      if (!disposed && listeners.size && lastIntent && !reconnectTimer && reconnects < 3) {
        const reconnectDelay = 1000 * 2 ** reconnects++
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null
          if (disposed || !lastIntent) return
          try { connect().postMessage({ protocol_version: 1, kind: 'recover', key: lastIntent.idempotency_key, resume: false }) }
          catch { /* The next explicit retry/reload can reconnect. No direct creation. */ }
        }, reconnectDelay)
      }
    })
    return connected
  }
  function request(intent: InitiationIntent, kind: 'initiate' | 'recover', resume = false): Promise<TaskOutcome<TaskReference>> {
    lastIntent = intent
    reconnects = 0
    const key = intent.idempotency_key
    // Replace a settled UI waiter, without changing worker work or its original intent.
    settle(key, { ok: false, error: { kind: 'unavailable', code: 'request_pending' } })
    return new Promise(resolve => {
      const timer = setTimeout(() => settle(key, { ok: false, error: { kind: 'timeout' } }), 60000)
      pending.set(key, { resolve, timer })
      try { connect().postMessage(kind === 'initiate' ? { protocol_version: 1, kind, intent: { idempotency_key: key } } : { protocol_version: 1, kind, key, resume }) }
      catch { settle(key, unavailable) }
    })
  }
  return {
    confirmationDelivery: 'subscription',
    initiate: intent => request(intent, 'initiate'),
    async recover(intent, resume) {
      const outcome = await request(intent, 'recover', resume)
      // Explicit Retry can safely submit the same intent if it never reached storage.
      if (resume && !outcome.ok && outcome.error.code === 'record_not_found') return request(intent, 'initiate')
      return outcome
    },
    subscribe(listener) { disposed = false; listeners.add(listener); return () => { listeners.delete(listener) } },
    subscribeCapture(listener) { captureListeners.add(listener); return () => { captureListeners.delete(listener) } },
    subscribeAction(listener) { actionListeners.add(listener); return () => { actionListeners.delete(listener) } },
    subscribeCaptureError(listener) { captureErrorListeners.add(listener); return () => { captureErrorListeners.delete(listener) } },
    acknowledge(key, taskId) {
      if (key !== lastIntent?.idempotency_key) return
      try { port?.postMessage({ protocol_version: 1, kind: 'received', key, task_id: taskId, confirmation: true, input: lastIntent.input }) }
      catch { console.warn('apartment.receipt_unconfirmed', { idempotency_key: key, task_id: taskId }) }
    },
    disconnect() {
      disposed = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      reconnectTimer = null
      const previous = port; port = null
      previous?.disconnect()
      for (const key of pending.keys()) settle(key, unavailable)
    },
  }
}
