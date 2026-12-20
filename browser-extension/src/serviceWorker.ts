import { ExtensionBoundaryError, validateEnvelope, type InitiationRecord, type BrowserEnvelope } from '../../frontend/src/features/apartment-search/types/extensionProtocol'
import type { TaskOutcome, TaskReference } from '../../frontend/src/features/apartment-search/types/task'
import { createInitiationLedger, log, type Requester } from './initiationLedger'
import { createTaskCreationClient } from './taskCreationClient'
import { createExecutionStore, type ExecutionStore } from './executionStore'
import { createTargetSiteExecution } from './targetSiteExecution'
import { createActionTransport } from './actionTransport'
import { createUIActionExecution } from './uiActionExecution'
import { createWorkflowRunner } from './workflowRunner'

declare const __FRONTEND_ORIGINS__: string[]
declare const __API_FACADE__: string
const alarmName = (key: string) => `apartment:${key}`
const delay = (count: number) => [60000, 120000, 240000][Math.min(Math.max(count - 1, 0), 2)]

export function validateSender(sender: chrome.runtime.MessageSender | undefined, origins: string[], port: chrome.runtime.Port): Requester {
  if (!sender?.url || !sender.origin || !sender.documentId || !sender.tab || sender.tab.id === undefined || sender.tab.incognito || sender.frameId !== 0 || sender.id) throw new ExtensionBoundaryError('untrusted_sender', 'sender')
  const url = new URL(sender.url)
  if (url.protocol !== 'https:' || url.origin !== sender.origin || !origins.includes(url.origin) || url.username || url.password) throw new ExtensionBoundaryError('untrusted_sender', 'sender')
  return { origin: url.origin, tabId: sender.tab.id, documentId: sender.documentId, port }
}

/** Concrete composition root; exposed as a factory for deterministic Chrome API fixtures. */
export function startExtension(api: typeof chrome, origins: string[], facade: string, fetcher: typeof fetch = fetch, executionStore: ExecutionStore = createExecutionStore()) {
  const ledger = createInitiationLedger(api.storage.session)
  const client = createTaskCreationClient(facade, fetcher)
  const connections = new Map<number, Requester>()
  const recipients = new Map<string, Requester>()
  const live = new Map<string, Promise<void>>()
  const receiptWrites = new Map<string, Promise<void>>()
  let workflow: ReturnType<typeof createWorkflowRunner>
  const actionExecution = createUIActionExecution(api, executionStore, async (id, key) => await client.reportWorking(id, key) === 'continue')
  const actionTransport = createActionTransport(api, executionStore, facade, client, async action => {
    await workflow.prepare(action)
    return actionExecution.execute(action)
  }, (input, event) => {
    const binding = recipients.get(input.key)
    if (binding && current(binding) && binding.origin === input.origin && binding.tabId === input.frontend_tab_id) {
      try { binding.port.postMessage(event) }
      catch { log('frontend_action_delivery_failed', input.key, { task_id: input.task_id }, 'warn') }
    } else log('frontend_action_delivery_pending', input.key, { task_id: input.task_id, ss_id: event.ss_id, status: event.status }, 'warn')
  })
  const execution = createTargetSiteExecution(api, executionStore, (input, record) => {
    if (record.status === 'completed') void workflow.run(record.task_id).catch(() => {})
    const binding = recipients.get(input.key)
    if (binding && current(binding) && binding.origin === input.origin && binding.tabId === input.frontend_tab_id) {
      try {
        binding.port.postMessage({ protocol_version: 1, kind: 'capture', key: input.key, record })
        log('frontend_capture_record_sent', input.key, { task_id: record.task_id, ss_id: record.ss_id, status: record.status, tab_id: binding.tabId })
      }
      catch { log('frontend_capture_record_send_failed', input.key, { task_id: record.task_id }, 'warn') }
    } else log('frontend_capture_record_pending_no_connection', input.key, { task_id: record.task_id, ss_id: record.ss_id, status: record.status }, 'warn')
  })
  workflow = createWorkflowRunner(api, executionStore, client, execution, actionTransport, (input, reason, failed) => {
    void executionStore.getCapture(input.task_id).then(record => {
      const binding = recipients.get(input.key)
      if (binding && current(binding)) binding.port.postMessage({ protocol_version: 1, kind: 'ui_action', key: input.key,
        task_id: input.task_id, ss_id: record?.ss_id ?? crypto.randomUUID(), status: failed ? 'failed' : 'executed', reason: reason.slice(0, 200), terminal: failed })
    }).catch(() => {})
  })
  let ready: Promise<void>

  async function awaitInitialization() {
    const attempt = ready
    try { await attempt }
    catch {
      // Foreground retry can repair a transient initialization failure in this lifetime.
      if (ready === attempt) ready = reconcileRecovery()
      await ready
    }
  }

  function current(binding: Requester) { return connections.get(binding.tabId)?.port === binding.port }
  function send(binding: Requester, key: string, outcome: TaskOutcome<TaskReference>) {
    if (!current(binding)) { log('frontend_task_outcome_pending_no_connection', key, { tab_id: binding.tabId }, 'warn'); return }
    try {
      binding.port.postMessage({ protocol_version: 1, kind: 'confirmation', key, outcome })
      log(outcome.ok ? 'frontend_task_confirmation_sent' : 'frontend_task_failure_sent', key, {
        tab_id: binding.tabId, document_id: binding.documentId,
        ...(outcome.ok ? { task_id: outcome.value.task_id } : { reason: outcome.error.kind, code: outcome.error.code }),
      })
    }
    catch { log('frontend_task_outcome_send_failed', key, { tab_id: binding.tabId }, 'warn') }
  }
  function report(error: unknown, key: string, binding?: Requester) {
    const code = error instanceof ExtensionBoundaryError ? error.code : 'integration_failed'
    log('extension_initiation_failed', key, { code, stage: error instanceof ExtensionBoundaryError ? error.stage : 'worker' }, 'error')
    if (binding) send(binding, key, { ok: false, error: { kind: code === 'idempotency_key_reused' || code === 'requester_mismatch' ? 'rejected' : 'unavailable', code } })
  }
  async function ensureRecoveryAlarm(record: InitiationRecord) {
    if (record.received || record.recovery !== 'active') return
    const name = alarmName(record.intent.idempotency_key)
    try {
      if (!await api.alarms.get(name)) await api.alarms.create(name, { when: Math.max(Date.now() + 60000, record.nextDue) })
      if (!await api.alarms.get(name)) throw new Error('missing alarm')
    } catch { throw new ExtensionBoundaryError('alarm_failed', 'recovery') }
  }
  async function schedule(record: InitiationRecord) {
    const name = alarmName(record.intent.idempotency_key)
    if (record.received || record.recovery !== 'active') { await api.alarms.clear(name); return }
    // Replace an earlier check with the newly committed due time.
    await api.alarms.create(name, { when: Math.max(Date.now() + 60000, record.nextDue) })
    if (!await api.alarms.get(name)) throw new ExtensionBoundaryError('alarm_failed', 'recovery')
  }
  async function offerConfirmation(key: string, foreground = false) {
    let record = await ledger.get(key)
    if (!record?.outcome) return
    const binding = recipients.get(key)
    if (!foreground && (record.received || record.recovery !== 'active')) return
    if (!foreground || (!record.received && record.deliveries < 4)) {
      record = await ledger.update(key, item => ({ ...item, deliveries: Math.min(item.deliveries + 1, 4),
        nextDue: Date.now() + delay(item.deliveries + 1), recovery: item.deliveries + 1 >= 4 ? 'exhausted' : item.recovery }))
    }
    if (binding && current(binding)) {
      send(binding, key, record.outcome!)
    } else log('frontend_task_outcome_pending_no_connection', key, { confirmation_delivery_attempts: record.deliveries }, 'warn')
    await schedule(record)
  }
  async function commitOutcome(key: string, outcome: TaskOutcome<TaskReference>) {
    return ledger.update(key, record => {
      if (outcome.ok) {
        if (record.reference && record.reference.task_id !== outcome.value.task_id) throw new ExtensionBoundaryError('conflicting_identity', 'confirmation')
        return { ...record, phase: 'confirmed', reference: record.reference ?? outcome.value, outcome: record.reference ? { ok: true, value: record.reference } : outcome,
          recovery: 'active', nextDue: Date.now() + 60000 }
      }
      const auth = outcome.error.kind === 'unauthenticated'
      const uncertain = ['network', 'timeout', 'unavailable', 'invalid_response'].includes(outcome.error.kind)
      log(auth ? 'backend_task_creation_requires_sign_in' : uncertain ? 'backend_task_creation_outcome_unknown' : 'backend_task_creation_rejected', key, { reason: outcome.error.kind, code: outcome.error.code, backend_creation_attempts: record.submissions }, uncertain || auth ? 'warn' : 'info')
      return { ...record, outcome, phase: uncertain || auth ? 'uncertain' : 'rejected',
        recovery: auth || !uncertain ? 'suspended' : record.submissions >= 4 ? 'exhausted' : 'active', nextDue: Date.now() + delay(record.submissions) }
    })
  }
  function dispatchInitiation(key: string, foreground = false): Promise<void> {
    const existing = live.get(key)
    if (existing) return existing
    const work = (async () => {
      let record = await ledger.get(key)
      if (!record) throw new ExtensionBoundaryError('record_not_found', 'dispatch')
      if (record.reference) { await offerConfirmation(key, foreground); return }
      if (record.recovery !== 'active' || record.phase === 'rejected') {
        const binding = recipients.get(key)
        if (foreground && binding) send(binding, key, record.outcome ?? { ok: false, error: { kind: 'unavailable', code: 'recovery_exhausted' } })
        return
      }
      if (record.submissions >= 4) {
        record = await ledger.update(key, item => ({ ...item, recovery: 'exhausted' }))
        const binding = recipients.get(key)
        if (binding) send(binding, key, { ok: false, error: { kind: 'unavailable', code: 'recovery_exhausted' } })
        await schedule(record)
        return
      }
      await ensureRecoveryAlarm(record)
      const outcome = await client.submitCreation(record.intent, async () => {
        await ledger.update(key, item => {
          if (item.submissions >= 4) throw new ExtensionBoundaryError('recovery_exhausted', 'submission')
          return { ...item, phase: 'submitting', submissions: item.submissions + 1 }
        })
      })
      record = await commitOutcome(key, outcome)
      if (record.reference) {
        log('backend_task_reference_saved_in_session_storage', key, { task_id: record.reference.task_id })
        await offerConfirmation(key, true)
      }
      else {
        const binding = recipients.get(key)
        if (binding) send(binding, key, outcome)
        await schedule(record)
      }
    })().finally(() => { if (live.get(key) === work) live.delete(key) })
    live.set(key, work)
    return work
  }
  async function persistReceipt(message: Extract<BrowserEnvelope, { kind: 'received' }>, binding: Requester) {
    const { key, task_id: taskId, input } = message
    if (!current(binding) || recipients.get(key)?.port !== binding.port) throw new ExtensionBoundaryError('receipt_mismatch', 'receipt')
    const saved = await ledger.get(key)
    if (!saved || saved.origin !== binding.origin || saved.tabId !== binding.tabId || saved.reference?.task_id !== taskId) throw new ExtensionBoundaryError('receipt_mismatch', 'receipt')
    log('frontend_task_id_receipt_received', key, { task_id: taskId, tab_id: binding.tabId })
    const acceptance = await executionStore.acceptInput({ task_id: taskId, key, origin: binding.origin, frontend_tab_id: binding.tabId, input })
    if (acceptance === 'conflict') throw new ExtensionBoundaryError('receipt_input_mismatch', 'receipt')
    if (acceptance === 'stored') log('frontend_task_inputs_saved_in_indexeddb', key, { task_id: taskId, target_site: input.target_sites[0], store: 'task_inputs' })
    let record = saved
    if (!saved.received) {
      // Persisted inputs must remain recoverable even if this worker stops before dispatch.
      await api.alarms.create(`target-site:${taskId}`, { delayInMinutes: 1 })
      record = await ledger.update(key, item => {
        if (item.origin !== binding.origin || item.tabId !== binding.tabId || item.reference?.task_id !== taskId) throw new ExtensionBoundaryError('receipt_mismatch', 'receipt')
        return { ...item, received: true }
      })
      log('frontend_task_id_receipt_saved', key, { task_id: taskId, document_id: binding.documentId })
    } else log('frontend_task_id_receipt_already_saved', key, { task_id: taskId, document_id: binding.documentId })
    await schedule(record)
  }
  async function recordReceipt(message: Extract<BrowserEnvelope, { kind: 'received' }>, binding: Requester) {
    const key = message.key
    // Serialize only receipt validation/persistence. Browser execution has its own
    // in-flight guard, and must remain recoverable even for an already-saved receipt.
    const previous = receiptWrites.get(key) ?? Promise.resolve()
    const work = previous.catch(() => undefined).then(() => persistReceipt(message, binding))
    receiptWrites.set(key, work)
    try { await work }
    finally { if (receiptWrites.get(key) === work) receiptWrites.delete(key) }
    void client.reportWorking(message.task_id, key).catch(() => log('capture_progress_unavailable', key, { task_id: message.task_id }, 'warn'))
    await execution.onMessage({ type: 'target_site_received', task_id: message.task_id })
  }
  async function handleMessage(message: BrowserEnvelope, binding: Requester) {
    await awaitInitialization()
    if (!current(binding)) return
    const key = message.kind === 'initiate' ? message.intent.idempotency_key : message.key
    if (message.kind === 'received') { await recordReceipt(message, binding); return }
    log(message.kind === 'initiate' ? 'frontend_task_start_received' : 'frontend_task_recovery_requested', key, { tab_id: binding.tabId, ...(message.kind === 'recover' ? { retry_requested: message.resume } : {}) })
    let record = message.kind === 'initiate' ? await ledger.accept(message.intent, binding) : await ledger.get(key)
    if (!record) throw new ExtensionBoundaryError('record_not_found', 'recovery')
    if (!current(binding)) return
    if (record.origin !== binding.origin || record.tabId !== binding.tabId) throw new ExtensionBoundaryError('requester_mismatch', 'recovery')
    recipients.set(key, binding)
    log('frontend_connection_registered_for_task', key, { tab_id: binding.tabId, document_id: binding.documentId })
    if (message.kind === 'recover' && message.resume && !live.has(key) && record.recovery !== 'active' && record.phase !== 'rejected') {
      record = await ledger.update(key, item => ({ ...item, submissions: 0, deliveries: 0, recovery: 'active', nextDue: Date.now() + 60000 }))
      log('frontend_task_retry_accepted', key, {}, 'warn')
    }
    // A reconnect attaches immediately to live work. No new request is started.
    if (live.has(key)) return
    if (message.kind === 'recover' && !message.resume && !record.reference && record.submissions > 0) {
      await ensureRecoveryAlarm(record)
      let outcome: TaskOutcome<TaskReference> = record.outcome ?? { ok: false, error: { kind: 'unavailable', code: 'request_pending' } }
      // Reconnecting to an old auth failure must permit explicit Retry after sign-in,
      // rather than redirecting the now-authenticated user back to login forever.
      if (!outcome.ok && record.recovery === 'suspended' && outcome.error.kind === 'unauthenticated') outcome = { ok: false, error: { ...outcome.error, code: 'authentication_suspended' } }
      if (!outcome.ok && record.recovery === 'exhausted') outcome = { ok: false, error: { ...outcome.error, code: 'recovery_exhausted' } }
      send(binding, key, outcome)
      return
    }
    await dispatchInitiation(key, true)
  }
  async function reconcileRecovery() {
    await api.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    for (let record of await ledger.all()) {
      const key = record.intent.idempotency_key
      if (record.phase === 'submitting') {
        record = await ledger.update(key, item => ({ ...item, phase: 'uncertain', recovery: item.submissions >= 4 ? 'exhausted' : item.recovery }))
        log('backend_task_creation_unconfirmed_after_worker_restart', key, { backend_creation_attempts: record.submissions }, 'warn')
      }
      try {
        if (record.received || record.recovery !== 'active') await api.alarms.clear(alarmName(key))
        else await ensureRecoveryAlarm(record)
      } catch (error) { report(error, key) }
    }
  }
  api.runtime.onConnectExternal.addListener(port => {
    let binding: Requester
    try { binding = validateSender(port.sender, origins, port) } catch (error) { report(error, 'untrusted'); port.disconnect(); return }
    connections.set(binding.tabId, binding)
    port.onMessage.addListener(raw => {
      let message: BrowserEnvelope
      try { message = validateEnvelope(raw) } catch (error) { report(error, 'invalid'); port.disconnect(); return }
      const key = message.kind === 'initiate' ? message.intent.idempotency_key : message.key
      void handleMessage(message, binding).catch(error => {
        if (message.kind === 'received') {
          log('execution_failed', key, { task_id: message.task_id, code: error instanceof ExtensionBoundaryError ? error.code : 'execution_integration_failed' }, 'error')
          if (current(binding)) {
            try { binding.port.postMessage({ protocol_version: 1, kind: 'capture_error', key, task_id: message.task_id, error: 'Could not accept or capture the target website. Reload this page to retry the saved receipt.' }) } catch { /* Reconnection can recover persisted work. */ }
          }
        } else report(error, key, binding)
      })
    })
    port.onDisconnect.addListener(() => {
      if (current(binding)) connections.delete(binding.tabId)
      for (const [key, recipient] of recipients) if (recipient.port === port) recipients.delete(key)
    })
  })
  api.alarms.onAlarm.addListener(alarm => {
    if (!alarm.name.startsWith('apartment:')) return
    const key = alarm.name.slice('apartment:'.length)
    void (async () => {
      await awaitInitialization()
      const record = await ledger.get(key)
      if (!record) { await api.alarms.clear(alarm.name); return }
      if (live.has(key)) { await schedule({ ...record, nextDue: Date.now() + 60000 }); return }
      if (record.received || record.recovery !== 'active') { await api.alarms.clear(alarm.name); return }
      await dispatchInitiation(key)
    })().catch(error => report(error, key))
  })
  // Listener registration precedes asynchronous initialization. No onStartup restoration.
  ready = reconcileRecovery().then(() => execution.recover()).then(() => workflow.recover())
  void ready.catch(error => report(error, 'initialization'))
  return { ready, ledger, dispatchInitiation, reconcileRecovery, executionStore, actionTransport }
}

if (typeof __API_FACADE__ !== 'undefined') startExtension(chrome, __FRONTEND_ORIGINS__, __API_FACADE__)
