/** One owner for task continuation; transport, capture, queue and collector retain their boundaries. */
import type { ExecutionInput, ExecutionStore } from './executionStore'
import type { UIAction } from '../../frontend/src/features/apartment-search/types/actionProtocol'
import type { createTaskCreationClient } from './taskCreationClient'
import { createListingCollection } from './listingCollection'
import { finishDiscovery, recordAssessment, WORKFLOW_LIMITS, type WorkflowState } from './queueDiscovery'
import { RECORD_PREFIX, log } from './initiationLedger'
import { BackendTaskEndedError } from './taskDirective'

type Client = ReturnType<typeof createTaskCreationClient>
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
export function createWorkflowRunner(api: typeof chrome, store: ExecutionStore, client: Client,
  capture: { nextTurn(taskId: string): Promise<void> }, transport: { deliver(taskId: string): Promise<void>; stopped: Set<string> },
  notify: (input: ExecutionInput, reason: string, failed: boolean) => void) {
  const live = new Map<string, Promise<void>>()
  const eligibility = new Map<string, { until: number; result: Promise<boolean> }>()
  const backendEnded = new Map<string, string>()
  function rememberBackendStop(taskId: string) {
    const directive = client.getTaskDirective?.(taskId)
    backendEnded.set(taskId, directive?.state ?? 'ended')
  }
  async function bounded<T>(operation: () => Promise<T>, input: ExecutionInput, operationName: string): Promise<T> {
    let error: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      log('workflow_delivery_attempt', input.key, { task_id: input.task_id, operation: operationName, attempt: attempt + 1 })
      try { return await operation() } catch (failure) {
        if (failure instanceof BackendTaskEndedError) throw failure
        error = failure
      }
      log('workflow_delivery_unconfirmed', input.key, { task_id: input.task_id, operation: operationName, attempt: attempt + 1,
        retry_in_ms: attempt < 2 ? [8000, 16000][attempt] : null }, 'warn')
      if (attempt < 2) await sleep([8000, 16000][attempt])
    }
    throw error
  }
  async function stop(input: ExecutionInput, reason: string) {
    const backendState = backendEnded.get(input.task_id)
    if (backendState) reason = `Backend task ${backendState}`
    log('workflow_stopping', input.key, { task_id: input.task_id, reason: reason.slice(0, 100), backend_state: backendState ?? null, report_stuck: !backendState }, 'warn')
    transport.stopped.add(input.task_id)
    const state = await store.getWorkflow(input.task_id)
    const current = await store.getCapture(input.task_id)
    if (state) await store.updateWorkflow(input.task_id, item => ({ ...item, phase: 'stopped', stopped_reason: reason }))
    if (!backendState) {
      try { await bounded(() => client.reportStuck(input.task_id, input.key, { ss_id: current?.ss_id ?? crypto.randomUUID(), phase: state?.phase === 'data_saved' || state?.phase === 'stopped' ? 'data_save' : state?.phase ?? 'filtering', reason: reason.slice(0, 500) }), input, 'report_stuck') }
      catch (error) {
        if (error instanceof BackendTaskEndedError) log('workflow_backend_already_ended', input.key, { task_id: input.task_id })
        else log('workflow_terminal_report_unconfirmed', input.key, { task_id: input.task_id }, 'error')
      }
    }
    if (state) await Promise.all(state.worker_tabs.map(tab => api.tabs.remove(tab.tab_id).catch(() => {})))
    await api.storage.session.remove(RECORD_PREFIX + input.key)
    await store.deleteTask(input.task_id)
    await Promise.all([api.alarms.clear(`workflow:${input.task_id}`), api.alarms.clear(`ui-action:${input.task_id}`), api.alarms.clear(`target-site:${input.task_id}`)])
    eligibility.delete(input.task_id)
    backendEnded.delete(input.task_id)
    notify(input, reason, true)
  }
  const collector = createListingCollection(api, store, async id => {
    const cached = eligibility.get(id)
    if (cached && cached.until > Date.now()) return cached.result
    const input = await store.getInput(id)
    const result = input ? client.reportWorking(id, input.key, 'Collecting listing text and screenshots').then(value => {
      if (value === 'stop') rememberBackendStop(id)
      return value === 'continue'
    }) : Promise.resolve(false)
    eligibility.set(id, { until: Date.now() + 1000, result })
    return result
  })
  async function prepare(action: UIAction) {
    const receipt = await store.getDelivery(action.task_id, action.ss_id)
    if (receipt?.execution) return
    const updated = await store.updateWorkflow(action.task_id, state => {
      if (!['filtering', 'queue_discovery'].includes(state.phase)) throw new Error('INVALID_PHASE')
      if (state.phase === 'filtering' && ['queue_listings', 'queue_complete'].includes(action.action)) throw new Error('INVALID_PHASE')
      if (state.phase === 'queue_discovery' && ['filters_ready', 'type', 'select'].includes(action.action)) throw new Error('FILTER_CHANGE_DURING_DISCOVERY')
      const next = recordAssessment(state, action)
      const exhausted = next.no_progress_count >= WORKFLOW_LIMITS.noProgress || next.uncertain_count >= WORKFLOW_LIMITS.observations
      if (exhausted !== (action.action === 'stop_stuck')) throw new Error('RECOVERY_STATE_MISMATCH')
      return next
    })
    log('ui_agent_progress_assessed', action.task_id, { task_id: action.task_id, ss_id: action.ss_id,
      assessment: action.assessment?.status ?? null, no_progress_count: updated.no_progress_count, uncertain_count: updated.uncertain_count, phase: updated.phase })
  }
  async function run(taskId: string) {
    if (live.has(taskId)) return live.get(taskId)
    const promise = (async () => {
      const input = await store.getInput(taskId)
      if (!input) return
      await store.updateWorkflow(taskId, state => state)
      log('workflow_resumed', input.key, { task_id: taskId, phase: (await store.getWorkflow(taskId))?.phase })
      await api.alarms.create(`workflow:${taskId}`, { delayInMinutes: 1 })
      try {
        for (;;) {
          const state = await store.getWorkflow(taskId)
          if (!state || transport.stopped.has(taskId)) return
          if (state.phase === 'stopped') { await stop(input, state.stopped_reason ?? 'TASK_STOPPED'); return }
          if (state.phase === 'data_saved') { await store.releaseListings(taskId); return }
          if (state.turns >= WORKFLOW_LIMITS.turns) throw new Error('TURN_LIMIT_REACHED: discovery is incomplete')
          const directive = await client.reportWorking(taskId, input.key, state.phase === 'filtering' ? 'Applying and verifying search filters' : 'Discovering and saving listing links')
          if (directive === 'stop') { rememberBackendStop(taskId); await stop(input, 'Backend task ended'); return }
          if (directive !== 'continue') throw new Error('Task progress could not be confirmed')
          if (state.phase === 'queue_save') {
            if (!state.completion) throw new Error('COMPLETION_EVIDENCE_MISSING')
            const body = { kind: 'queue' as const, entries: state.entries, ...state.completion }
            const ack = await bounded(() => client.saveCollection(taskId, input.key, body), input, 'queue_save')
            await store.updateWorkflow(taskId, item => ({ ...item, queue_ack: ack, phase: 'collecting' }))
            log('workflow_phase_committed', input.key, { task_id: taskId, from: state.phase, to: 'collecting', queued_count: state.entries.length })
            notify(input, `Queue saved: ${state.entries.length} listings`, false)
            continue
          }
          if (state.phase === 'collecting') {
            await collector.collect(state)
            await store.updateWorkflow(taskId, item => ({ ...item, phase: 'data_save' }))
            log('workflow_phase_committed', input.key, { task_id: taskId, from: 'collecting', to: 'data_save', queued_count: state.entries.length })
            continue
          }
          if (state.phase === 'data_save') {
            const listings = await store.getListings(taskId)
            const body = { kind: 'data' as const, listings }
            if (new TextEncoder().encode(JSON.stringify(body)).length > WORKFLOW_LIMITS.saveBytes) throw new Error('Final collected data exceeds 64 MiB; coverage is incomplete')
            const ack = await bounded(() => client.saveCollection(taskId, input.key, body), input, 'data_save')
            if (ack.successful + ack.failed !== state.entries.length) throw new Error('DATA_ACK_COVERAGE_MISMATCH')
            await store.updateWorkflow(taskId, item => ({ ...item, data_ack: ack, phase: 'data_saved' }))
            await store.releaseListings(taskId)
            log('workflow_data_acknowledged', input.key, { task_id: taskId, phase: 'data_saved', successful: ack.successful, failed: ack.failed, local_payload_released: true })
            notify(input, `Collected data saved: ${ack.successful} successful, ${ack.failed} failed. ${ack.failed ? 'Coverage is incomplete.' : ''}`, false)
            await api.alarms.clear(`workflow:${taskId}`)
            return
          }
          const current = await store.getCapture(taskId)
          if (!current || current.status !== 'completed') throw new Error(current?.error ?? 'CURRENT_CAPTURE_UNAVAILABLE')
          await transport.deliver(taskId)
          if (!await store.getInput(taskId) || transport.stopped.has(taskId)) return
          const receipt = await store.getDelivery(taskId, current.ss_id)
          const action = receipt?.action
          if (!receipt?.execution || !action) throw new Error('ACTION_OUTCOME_MISSING')
          if (action.action === 'stop_stuck') { await stop(input, action.text!); return }
          const nextState = await store.updateWorkflow(taskId, item => {
            let next: WorkflowState = { ...item, last_action: action, last_action_result: receipt.execution === 'executed' ? 'executed' : receipt.execution === 'failed' ? 'failed' : 'uncertain', turns: item.turns + 1 }
            if (receipt.execution === 'executed' && action.action === 'filters_ready') next = { ...next, phase: 'queue_discovery', filter_signature: current.filter_signature }
            if (receipt.execution === 'executed' && action.action === 'queue_complete') {
              if (current.page_loading) throw new Error('RESULTS_STILL_LOADING')
              next = { ...next, ...finishDiscovery(next, action, current.listing_links ?? []) }
            }
            return next
          })
          log('workflow_turn_committed', input.key, { task_id: taskId, ss_id: current.ss_id, action: action.action, execution: receipt.execution,
            from: state.phase, to: nextState.phase, turns: nextState.turns })
          if (action.action === 'queue_complete') continue
          if (action.action === 'pause') { notify(input, action.text!, false); await sleep(1000) }
          await capture.nextTurn(taskId)
        }
      } catch (error) {
        await stop(input, error instanceof Error ? error.message : 'Workflow failed; coverage is incomplete')
      }
    })().finally(() => live.delete(taskId))
    live.set(taskId, promise)
    return promise
  }
  api.alarms.onAlarm.addListener(alarm => { if (alarm.name.startsWith('workflow:')) void run(alarm.name.slice(9)).catch(console.error) })
  return { run, prepare, async recover() { for (const input of await store.allInputs()) {
    const state = await store.getWorkflow(input.task_id), current = await store.getCapture(input.task_id)
    if (current?.status === 'completed' || (state && !['filtering', 'queue_discovery'].includes(state.phase))) void run(input.task_id).catch(console.error)
  } } }
}
