import { ACTION_PATH, ACTION_LIMITS, serverMessageSchema, type ActionDelivery, type DeliveryRecord, type UIAction } from '../../frontend/src/features/apartment-search/types/actionProtocol'
import type { ExecutionInput, ExecutionStore, StoredCapture } from './executionStore'
import { log, RECORD_PREFIX } from './initiationLedger'

export const ACK_TIMEOUT_MS = 30000
export const RETRY_DELAYS = [8000, 16000] as const
type Client = { refreshSession(key: string): Promise<boolean>; reportWorking(taskId: string, key: string): Promise<'continue' | 'stop' | 'unavailable'> }
type Options = { socketFactory?: (url: string) => WebSocket; sleep?: (ms: number) => Promise<void> }
const sleepDefault = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export async function packAction(input: ExecutionInput, capture: StoredCapture): Promise<ArrayBuffer> {
  if (capture.task_id !== input.task_id || capture.status !== 'completed' || !capture.annotated_screenshot || !capture.compact_element_map) throw new Error('CAPTURE_UNAVAILABLE')
  const screenshot = Uint8Array.from(atob(capture.annotated_screenshot.split(',')[1] ?? ''), character => character.charCodeAt(0))
  const rawMap = JSON.parse(await capture.compact_element_map.text())
  if (capture.workflow) rawMap.workflow = capture.workflow
  const map = new TextEncoder().encode(JSON.stringify(rawMap))
  const header = new TextEncoder().encode(JSON.stringify({ type: 'action', task_id: input.task_id, ss_id: capture.ss_id,
    image_size: screenshot.byteLength, element_map_size: map.byteLength, requirements: input.input.requirements, target_site: input.input.target_sites[0] }))
  if (!screenshot.length || !map.length || header.length > ACTION_LIMITS.header || screenshot.length > ACTION_LIMITS.image || map.length > ACTION_LIMITS.map) throw new Error('MESSAGE_TOO_LARGE')
  const frame = new Uint8Array(4 + header.length + screenshot.length + map.length)
  new DataView(frame.buffer).setUint32(0, header.length, false)
  frame.set(header, 4); frame.set(screenshot, 4 + header.length); frame.set(map, 4 + header.length + screenshot.length)
  return frame.buffer
}

/** Original worker only. Upload budget and acknowledged result recovery are distinct. */
export function createActionTransport(api: typeof chrome, store: ExecutionStore, facade: string, client: Client,
  execute: (action: UIAction) => Promise<'executed' | 'failed' | 'uncertain'>,
  deliverFrontend: (input: ExecutionInput, event: ActionDelivery) => void, options: Options = {}) {
  const live = new Map<string, Promise<void>>()
  const stopped = new Set<string>()
  const sockets = new Map<string, WebSocket>()
  const sleep = options.sleep ?? sleepDefault
  const socketFactory = options.socketFactory ?? (url => new WebSocket(url))
  const alarmName = (id: string) => `ui-action:${id}`
  function display(input: ExecutionInput, identity: { task_id: string; ss_id: string }, status: ActionDelivery['status'], rest: Partial<ActionDelivery> = {}) {
    deliverFrontend(input, { protocol_version: 1, kind: 'ui_action', key: input.key, task_id: identity.task_id, ss_id: identity.ss_id, status, ...rest })
  }
  async function cleanup(input: ExecutionInput, ssId: string, reason: string) {
    stopped.add(input.task_id)
    sockets.get(input.task_id)?.close(); sockets.delete(input.task_id)
    try {
      // Record terminal intent before crossing the IndexedDB/session boundary.
      // Interrupted cleanup can continue after restart without uploading again.
      await store.updateDelivery({ task_id: input.task_id, ss_id: ssId }, { terminalReason: reason })
      await api.storage.session.remove(RECORD_PREFIX + input.key)
      await store.deleteTask(input.task_id)
      await Promise.all([api.alarms.clear(alarmName(input.task_id)), api.alarms.clear(`target-site:${input.task_id}`), api.alarms.clear(`apartment:${input.key}`)])
      log('ui_action_data_cleared', input.key, { task_id: input.task_id, ss_id: ssId, reason }, 'warn')
      display(input, { task_id: input.task_id, ss_id: ssId }, 'failed', { reason, terminal: true })
    } catch {
      log('ui_action_cleanup_failed', input.key, { task_id: input.task_id, ss_id: ssId, reason }, 'error')
      display(input, { task_id: input.task_id, ss_id: ssId }, 'failed', { reason: 'LOCAL_CLEANUP_FAILED', terminal: true })
    }
  }
  async function cycle(input: ExecutionInput, record: DeliveryRecord, frame?: ArrayBuffer): Promise<{ reason: string; terminal?: boolean; refresh?: boolean; done?: boolean }> {
    const cookie = await api.cookies.get({ url: new URL('/', facade).href, name: 'access_token' })
    if (!cookie?.value) return { reason: 'AUTH_REQUIRED', terminal: true }
    const url = new URL(ACTION_PATH, facade); url.protocol = 'wss:'
    log('ui_action_socket_connecting', input.key, { task_id: input.task_id, ss_id: record.ss_id, resume: record.acknowledged, frame_bytes: frame?.byteLength ?? 0 })
    return new Promise(resolve => {
      const socket = socketFactory(url.href)
      sockets.set(input.task_id, socket)
      let settled = false, dispatched = false, actionRunning = false
      let timer: ReturnType<typeof setTimeout>
      let chain = Promise.resolve()
      function finish(result: { reason: string; terminal?: boolean; refresh?: boolean; done?: boolean }) {
        if (settled) return
        settled = true; clearTimeout(timer)
        if (sockets.get(input.task_id) === socket) sockets.delete(input.task_id)
        socket.close(); resolve(result)
      }
      timer = setTimeout(() => finish({ reason: 'CONNECTION_TIMEOUT' }), 10000)
      socket.onopen = () => { if (!settled) {
        log('ui_action_socket_opened', input.key, { task_id: input.task_id, ss_id: record.ss_id })
        socket.send(JSON.stringify({ type: 'auth', task_id: input.task_id, access_token: cookie.value }))
      } }
      socket.onerror = () => { if (!actionRunning) finish({ reason: 'CONNECTION_FAILED' }) }
      socket.onclose = event => { if (!actionRunning) finish({ reason: 'CONNECTION_CLOSED', refresh: event.code === 4401 }) }
      socket.onmessage = event => {
        if (settled) return
        let parsed: ReturnType<typeof serverMessageSchema.safeParse>
        try { parsed = serverMessageSchema.safeParse(JSON.parse(String(event.data))) }
        catch { finish({ reason: 'INVALID_RESPONSE', terminal: true }); return }
        if (!parsed.success) { finish({ reason: 'INVALID_RESPONSE', terminal: true }); return }
        const message = parsed.data
        if (message.task_id !== null && message.task_id !== input.task_id) { finish({ reason: 'TASK_MISMATCH', terminal: true }); return }
        if ('ss_id' in message && message.ss_id !== null && message.ss_id !== record.ss_id) { finish({ reason: 'SCREENSHOT_MISMATCH', terminal: true }); return }
        if (message.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong', task_id: input.task_id, ping_id: message.ping_id }))
          if (!dispatched) {
            dispatched = true; clearTimeout(timer)
            if (record.acknowledged) socket.send(JSON.stringify({ type: 'resume', task_id: input.task_id, ss_id: record.ss_id }))
            else if (frame) socket.send(frame)
            log('ui_action_request_dispatched', input.key, { task_id: input.task_id, ss_id: record.ss_id, operation: record.acknowledged ? 'resume' : 'upload', frame_bytes: frame?.byteLength ?? 0 })
            timer = setTimeout(() => finish({ reason: record.acknowledged ? 'RESULT_TIMEOUT' : 'ACK_TIMEOUT' }), record.acknowledged ? 60000 : ACK_TIMEOUT_MS)
          }
          return
        }
        if (message.type === 'ready') return
        if (message.type === 'ack') { clearTimeout(timer); timer = setTimeout(() => finish({ reason: 'RESULT_TIMEOUT' }), 60000) }
        if (message.type === 'action') { actionRunning = true; clearTimeout(timer) }
        chain = chain.then(async () => {
          if (settled) return
          if (message.type === 'ack') {
            record = await store.updateDelivery(record, { acknowledged: true, nextDue: 0 })
            await store.releasePayload(record.task_id)
            display(input, record, 'acknowledged')
            log('ui_action_acknowledged', input.key, { task_id: record.task_id, ss_id: record.ss_id })
          } else if (message.type === 'action') {
            // A result is accepted only after the upload's durable ACK was recorded.
            if (!record.acknowledged) { finish({ reason: 'ACTION_BEFORE_ACK', terminal: true }); return }
            log('ui_agent_action_received', input.key, { task_id: input.task_id, ss_id: record.ss_id, action: message.action, input_ss_ids: message.input_ss_ids ?? [message.ss_id] })
            const outcome = await execute(message)
            const executionReceipt = await store.getDelivery(record.task_id, record.ss_id)
            display(input, record, outcome, { action: message, reason: executionReceipt?.reason })
            // Browser failure/uncertainty needs a fresh observation, not transport cleanup.
            finish({ reason: executionReceipt?.reason ?? outcome.toUpperCase(), done: true })
          } else if (message.type === 'reject') finish({ reason: message.reason, terminal: true })
          else if (message.type === 'error') finish({ reason: message.reason, terminal: !message.retryable, refresh: message.reason === 'AUTH_EXPIRED' })
        }).catch(() => finish({ reason: 'LOCAL_STORAGE_OR_EXECUTION_FAILED', terminal: true }))
      }
    })
  }

  function deliver(taskId: string): Promise<void> {
    if (stopped.has(taskId)) return Promise.resolve()
    const existing = live.get(taskId)
    if (existing) return existing
    const work = (async () => {
      const input = await store.getInput(taskId)
      const capture = await store.getCapture(taskId)
      if (!input || !capture || capture.status !== 'completed') return
      let record = await store.getDelivery(taskId, capture.ss_id) ?? await store.updateDelivery(capture, {})
      if (record.terminalReason) { await cleanup(input, record.ss_id, record.terminalReason); return }
      if (record.execution) {
        if (record.execution === 'executing') record = await store.updateDelivery(record, { execution: 'uncertain', reason: 'EXECUTION_INTERRUPTED' })
        display(input, record, record.execution === 'executed' ? 'executed' : record.execution === 'uncertain' ? 'uncertain' : 'failed', { action: record.action, reason: record.reason })
        return
      }
      let frame: ArrayBuffer | undefined
      try { if (!record.acknowledged) frame = await packAction(input, capture) }
      catch (error) { await cleanup(input, record.ss_id, error instanceof Error ? error.message : 'PACK_FAILED'); return }
      // Browser-managed wakeup is a fallback. Fine-grained 8/16s waits use timers.
      await api.alarms.create(alarmName(taskId), { delayInMinutes: 1 })
      const progressTimer = setInterval(() => { void client.reportWorking(taskId, input.key).then(result => {
        if (result === 'stop') { stopped.add(taskId); sockets.get(taskId)?.close() }
      }).catch(() => log('ui_action_progress_unavailable', input.key, { task_id: taskId }, 'warn')) }, 60000)
      try {
        for (;;) {
          if (stopped.has(taskId)) { await cleanup(input, record.ss_id, 'TASK_STOPPED'); return }
          if ((!record.acknowledged && record.attempts >= 3) || (record.acknowledged && (record.resumeAttempts ?? 0) >= 3)) {
            await cleanup(input, record.ss_id, 'DELIVERY_EXHAUSTED'); return
          }
          if (record.nextDue > Date.now()) await sleep(record.nextDue - Date.now())
          if (await client.reportWorking(taskId, input.key) === 'stop') { await cleanup(input, record.ss_id, 'TASK_STOPPED'); return }
          record = await store.updateDelivery(record, record.acknowledged ? { resumeAttempts: (record.resumeAttempts ?? 0) + 1 } : { attempts: record.attempts + 1 })
          display(input, record, record.acknowledged ? 'acknowledged' : 'sending')
          let result
          try { result = await cycle(input, record, frame) }
          catch { result = { reason: 'CONNECTION_FAILED' } }
          record = (await store.getDelivery(taskId, record.ss_id)) ?? record
          if (result.done) { await api.alarms.clear(alarmName(taskId)); return }
          if (result.terminal) { await cleanup(input, record.ss_id, result.reason); return }
          if (result.refresh && !await client.refreshSession(input.key)) { await cleanup(input, record.ss_id, 'AUTH_REQUIRED'); return }
          const count = record.acknowledged ? record.resumeAttempts ?? 0 : record.attempts
          const delay = RETRY_DELAYS[Math.max(0, Math.min(count - 1, 1))]
          record = await store.updateDelivery(record, { nextDue: Date.now() + delay })
          log('ui_action_retry_scheduled', input.key, { task_id: taskId, ss_id: record.ss_id, attempts: record.attempts, acknowledged: record.acknowledged, reason: result.reason, delay_ms: delay }, 'warn')
        }
      } finally { clearInterval(progressTimer) }
    })().catch(error => { log('ui_action_transport_failed', 'unknown', { task_id: taskId, reason: error instanceof Error ? error.message.slice(0, 100) : 'TRANSPORT_FAILED' }, 'error'); throw error })
      .finally(() => live.delete(taskId))
    live.set(taskId, work)
    return work
  }
  async function recover() {
    for (const input of await store.allInputs()) {
      const capture = await store.getCapture(input.task_id)
      if (capture?.status === 'completed') void deliver(input.task_id).catch(() => {})
    }
  }
  api.alarms.onAlarm.addListener(alarm => { if (alarm.name.startsWith('ui-action:')) void deliver(alarm.name.slice(10)).catch(() => {}) })
  return { deliver, recover, stopped }
}
