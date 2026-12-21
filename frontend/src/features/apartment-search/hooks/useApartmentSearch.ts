import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import * as apartmentApi from '@/features/apartment-search/api/apartmentSearchApi'
import { SESSION_INTENT_KEY, type CaptureRecord } from '@/features/apartment-search/types/extensionProtocol'
import { startSchema, inputSchema, isTerminal, referenceSchema, type ExtensionInitiationAdapter, type InitiationIntent, type TaskApi, type TaskFailure, type TaskInputSnapshot, type TaskOutcome, type TaskReference } from '@/features/apartment-search/types/task'
import { compareSnapshot, initialTaskState, taskReducer, type TaskAction } from '@/features/apartment-search/utils/taskState'
import { useTaskPolling, type PollingTarget } from '@/features/apartment-search/hooks/useTaskPolling'
import type { ActionDelivery } from '../types/actionProtocol'
import { useUIAgentSteps } from './useUIAgentSteps'
import { clearPendingSearch, loadPendingSearch } from '@/features/apartment-search/utils/handoffStorage'

type Options = { adapter?: ExtensionInitiationAdapter; api?: TaskApi; onUnauthenticated?: () => void; initiationTimeoutMs?: number }
const uncertainCreation = (error: TaskFailure) => ['network', 'timeout', 'unavailable', 'invalid_response'].includes(error.kind)

/** Own actions and guards; every response feeds the same acceptance path. */
export function useApartmentSearch({ adapter, api = apartmentApi, onUnauthenticated, initiationTimeoutMs = 60000 }: Options = {}) {
  const [state, dispatch] = useReducer(taskReducer, initialTaskState)
  const latest = useRef(initialTaskState)
  const alive = useRef(false)
  const generation = useRef(0)
  const invocation = useRef(0)
  const startGuard = useRef(false)
  const cancelGuard = useRef(false)
  const deadlineTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [target, setTarget] = useState<PollingTarget | null>(null)
  const [authSuspended, setAuthSuspended] = useState(false)
  const [capture, setCapture] = useState<CaptureRecord | null>(null)
  const [captureError, setCaptureError] = useState<string | null>(null)
  const [uiAction, setUIAction] = useState<ActionDelivery | null>(null)
  const uiAgentTrace = useUIAgentSteps(state.task?.task_id ?? null)
  const send = useCallback((action: TaskAction) => {
    latest.current = taskReducer(latest.current, action)
    dispatch(action)
  }, [])
  const invalidate = useCallback(() => {
    alive.current = false
    generation.current++
    invocation.current++
    if (deadlineTimer.current) clearTimeout(deadlineTimer.current)
  }, [])
  useEffect(() => {
    alive.current = true
    return invalidate
  }, [invalidate])
  const failAuth = useCallback(() => {
    setAuthSuspended(true)
    onUnauthenticated?.()
  }, [onUnauthenticated])
  const acceptSnapshot = useCallback((snapshot: TaskReference, token: number) => {
    if (!alive.current || token !== generation.current) return 'obsolete' as const
    const acceptance = compareSnapshot(latest.current.task, snapshot)
    if (acceptance === 'inconsistent') {
      console.warn('apartment.snapshot_inconsistent', { task_id: snapshot.task_id, updated_at: snapshot.updated_at, state: snapshot.state, stage: snapshot.stage })
      send({ type: 'updates', unavailable: true })
    } else if (acceptance === 'accept' || acceptance === 'same') {
      send({ type: 'snapshot', snapshot })
      // Finished attempts must not capture the next interpretation's start command.
      if (isTerminal(snapshot.state)) {
        try { sessionStorage.removeItem(SESSION_INTENT_KEY) }
        catch { console.warn('apartment.recovery_cleanup_failed', { task_id: snapshot.task_id }) }
      }
    }
    return acceptance
  }, [send])

  const onStatus = useCallback((result: TaskOutcome<TaskReference>, requested: PollingTarget) => {
    if (!alive.current || requested.generation !== generation.current) return 'obsolete' as const
    const tracked = latest.current.task
    if (tracked && tracked.task_id !== requested.taskId) return 'obsolete' as const
    if (result.ok) {
      if (result.value.task_id !== requested.taskId) return 'obsolete' as const
      return acceptSnapshot(result.value, requested.generation)
    }
    if (tracked && isTerminal(tracked.state)) return 'obsolete' as const
    if (!latest.current.updatesUnavailable) console.warn('apartment.updates_unavailable', { task_id: requested.taskId, reason: result.error.kind })
    send({ type: 'updates', unavailable: true })
    if (result.error.kind === 'unauthenticated') failAuth()
    if (result.error.kind === 'not_found') send({ type: 'failure', error: result.error })
  }, [acceptSnapshot, failAuth, send])

  const polling = useTaskPolling({ target, enabled: !!target && (!state.task || !isTerminal(state.task.state)) && !authSuspended,
    getStatus: api.getTaskStatus, onResult: onStatus })

  const acceptConfirmation = useCallback((key: string, snapshot: TaskReference, token: number) => {
    if (!alive.current || token !== generation.current || key !== latest.current.intent?.idempotency_key) return
    const parsed = referenceSchema.safeParse(snapshot)
    if (!parsed.success) return
    const tracked = latest.current.task
    if (tracked && tracked.task_id !== snapshot.task_id) return
    const acceptance = acceptSnapshot(parsed.data, token)
    // An older redelivered creation snapshot can acknowledge an already adopted identity.
    if (acceptance === 'inconsistent') return
    if (acceptance === 'obsolete' && tracked?.task_id !== snapshot.task_id) return
    startGuard.current = false
    setTarget(previous => previous?.taskId === snapshot.task_id && previous.generation === token ? previous : { taskId: snapshot.task_id, generation: token })
    adapter?.acknowledge?.(key, snapshot.task_id)
  }, [acceptSnapshot, adapter])

  const runIntent = useCallback(async (intent: InitiationIntent, token: number, resume = false, recovering = false) => {
    const call = ++invocation.current
    let timer: ReturnType<typeof setTimeout> | null = null
    let result: TaskOutcome<TaskReference>
    try {
      result = await Promise.race([
        adapter ? ((resume || recovering) && adapter.recover ? adapter.recover(intent, resume) : adapter.initiate(intent)) : Promise.resolve({ ok: false as const, error: { kind: 'extension_unavailable' as const } }),
        new Promise<TaskOutcome<TaskReference>>((resolve) => {
          timer = setTimeout(() => resolve({ ok: false, error: { kind: 'timeout' } }), initiationTimeoutMs)
          deadlineTimer.current = timer
        }),
      ])
    } catch { result = { ok: false, error: { kind: 'unavailable' } } }
    finally {
      if (timer) clearTimeout(timer)
      if (deadlineTimer.current === timer) deadlineTimer.current = null
    }
    if (!alive.current || generation.current !== token || invocation.current !== call) return
    startGuard.current = false
    if (!result.ok && latest.current.task) return
    if (result.ok) {
      const parsed = referenceSchema.safeParse(result.value)
      if (!parsed.success) result = { ok: false, error: { kind: 'invalid_response' } }
      else {
        // The real bridge also resolves this promise, but its subscription already
        // adopted this delivery and sent its receipt. Promise-only adapters adopt here.
        if (adapter?.confirmationDelivery !== 'subscription') acceptConfirmation(intent.idempotency_key, parsed.data, token)
        return
      }
    }
    if (!result.ok && result.error.kind === 'active_task' && result.error.taskId) {
      const next = { taskId: result.error.taskId, generation: token }
      setTarget(next)
      const reconciled = await polling.requestStatus('conflict', next)
      if (!alive.current || generation.current !== token) return
      if (!reconciled?.ok) send({ type: 'failure', error: reconciled && !reconciled.ok ? reconciled.error : { kind: 'unavailable' }, uncertainty: 'initiation' })
      return
    }
    if (!result.ok) {
      const uncertainty = uncertainCreation(result.error) || (adapter?.recover && ['extension_unavailable', 'unauthenticated'].includes(result.error.kind)) ? 'initiation' : undefined
      if (uncertainty) console.warn('apartment.initiation_unconfirmed', { idempotency_key: intent.idempotency_key, reason: result.error.kind })
      send({ type: 'failure', error: result.error, uncertainty })
      if (result.error.kind === 'unauthenticated' && result.error.code !== 'authentication_suspended') failAuth()
    }
  }, [adapter, initiationTimeoutMs, acceptConfirmation, polling, send, failAuth])

  useEffect(() => {
    if (!adapter) {
      try {
        if (loadPendingSearch()) send({ type: 'failure', error: { kind: 'extension_unavailable', code: 'extension_not_configured' } })
      } catch {
        send({ type: 'failure', error: { kind: 'unavailable', code: 'page_storage_failed' } })
      }
      return
    }
    const unsubscribeCapture = adapter.subscribeCapture?.(delivery => {
      if (alive.current && delivery.key === latest.current.intent?.idempotency_key && delivery.record.task_id === latest.current.task?.task_id) {
        setCapture(delivery.record); setCaptureError(null); uiAgentTrace.recordCapture(delivery.record)
      }
    })
    const unsubscribeCaptureError = adapter.subscribeCaptureError?.(delivery => {
      if (alive.current && delivery.key === latest.current.intent?.idempotency_key && delivery.task_id === latest.current.task?.task_id) setCaptureError(delivery.error)
    })
    const unsubscribeAction = adapter.subscribeAction?.(delivery => {
      if (!alive.current || delivery.key !== latest.current.intent?.idempotency_key || delivery.task_id !== latest.current.task?.task_id) return
      setUIAction(delivery)
      uiAgentTrace.recordAction(delivery)
      if (delivery.terminal) {
        try { sessionStorage.removeItem(SESSION_INTENT_KEY) }
        catch { setCaptureError('Could not clear this page’s saved recovery state.') }
        setCapture(null)
      }
    })
    const unsubscribe = adapter.subscribe?.(delivery => {
      if (!alive.current || latest.current.intent?.idempotency_key !== delivery.key) return
      if (delivery.outcome.ok) acceptConfirmation(delivery.key, delivery.outcome.value, generation.current)
      else if (!latest.current.task) {
        startGuard.current = false
        const error = delivery.outcome.error
        if (error.kind === 'active_task' && error.taskId) {
          const next = { taskId: error.taskId, generation: generation.current }
          setTarget(next)
          void polling.requestStatus('conflict', next)
        } else {
          send({ type: 'failure', error, uncertainty: uncertainCreation(error) || error.kind === 'extension_unavailable' || error.kind === 'unauthenticated' ? 'initiation' : undefined })
          if (error.kind === 'unauthenticated' && error.code !== 'authentication_suspended') failAuth()
        }
      }
    })
    try {
      const saved = sessionStorage.getItem(SESSION_INTENT_KEY)
      const pending = loadPendingSearch()
      if (saved || pending) {
        const parsed = startSchema.safeParse(saved ? JSON.parse(saved) : pending)
        if (!parsed.success) throw new Error('invalid_session_intent')
        // Persist ownership before consuming the command. StrictMode, reload and Back
        // then recover the same key instead of creating a second search.
        sessionStorage.setItem(SESSION_INTENT_KEY, JSON.stringify(parsed.data))
        clearPendingSearch()
        generation.current++
        send({ type: 'start', intent: parsed.data })
        startGuard.current = true
        void runIntent(parsed.data, generation.current, false, !!saved)
      }
    } catch {
      send({ type: 'failure', error: { kind: 'unavailable', code: 'page_storage_failed' } })
    }
    return () => { unsubscribe?.(); unsubscribeCapture?.(); unsubscribeCaptureError?.(); unsubscribeAction?.(); adapter.disconnect?.() }
    // Lifecycle subscription uses refs; request/poll callbacks must not remount recovery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter])

  const start = useCallback(async (input: TaskInputSnapshot) => {
    const current = latest.current
    if (startGuard.current || current.operation === 'starting' || current.uncertainty === 'initiation' || (current.task && !isTerminal(current.task.state))) return
    const parsed = inputSchema.safeParse(input)
    if (!parsed.success) { send({ type: 'failure', error: { kind: 'rejected' } }); return }
    startGuard.current = true
    generation.current++
    setTarget(null)
    setCapture(null)
    setCaptureError(null)
    setUIAction(null)
    const intent = { idempotency_key: crypto.randomUUID(), input: parsed.data }
    send({ type: 'start', intent })
    if (adapter?.recover) {
      try { sessionStorage.setItem(SESSION_INTENT_KEY, JSON.stringify(intent)) }
      catch {
        startGuard.current = false
        send({ type: 'failure', error: { kind: 'unavailable', code: 'page_storage_failed' }, uncertainty: 'initiation' })
        return
      }
    }
    await runIntent(intent, generation.current)
  }, [runIntent, send, adapter])
  const retryInitiation = useCallback(async () => {
    if (startGuard.current || !latest.current.intent || latest.current.uncertainty !== 'initiation') return
    startGuard.current = true
    send({ type: 'retry' })
    if (adapter?.recover) {
      try { sessionStorage.setItem(SESSION_INTENT_KEY, JSON.stringify(latest.current.intent)) }
      catch { startGuard.current = false; send({ type: 'failure', error: { kind: 'unavailable', code: 'page_storage_failed' }, uncertainty: 'initiation' }); return }
    }
    setAuthSuspended(false)
    await runIntent(latest.current.intent, generation.current, true)
  }, [runIntent, send, adapter])

  const cancel = useCallback(async () => {
    const task = latest.current.task
    if (!task || isTerminal(task.state) || cancelGuard.current || latest.current.operation === 'cancelling') return
    const token = generation.current
    cancelGuard.current = true
    send({ type: 'cancelling' })
    let result: TaskOutcome<TaskReference>
    try { result = await api.cancelTask(task.task_id) }
    catch { result = { ok: false, error: { kind: 'unavailable' } } }
    finally { cancelGuard.current = false }
    if (!alive.current || token !== generation.current || isTerminal(latest.current.task!.state)) return
    if (result.ok) {
      const acceptance = acceptSnapshot(result.value, token)
      if (acceptance === 'accept' || acceptance === 'same') send({ type: 'settled' })
      else {
        send({ type: 'failure', error: { kind: 'invalid_response' }, uncertainty: 'cancellation' })
        await polling.requestStatus('conflict', { taskId: task.task_id, generation: token })
      }
    } else if (result.error.kind === 'already_ended') {
      const next = { taskId: task.task_id, generation: token }
      await polling.requestStatus('conflict', next)
      if (!alive.current || token !== generation.current || isTerminal(latest.current.task!.state)) return
      await polling.requestStatus('consistency', next)
      if (!alive.current || token !== generation.current || isTerminal(latest.current.task!.state)) return
      send({ type: 'failure', error: { kind: 'unavailable' }, uncertainty: 'cancellation' })
    } else {
      send({ type: 'failure', error: result.error, uncertainty: 'cancellation' })
      console.warn('apartment.cancellation_unconfirmed', { task_id: task.task_id, reason: result.error.kind })
      if (result.error.kind === 'unauthenticated') failAuth()
    }
  }, [api, send, acceptSnapshot, polling, failAuth])

  return { state, capture, captureError, uiAction, uiAgentTrace, start, retryInitiation, cancel,
    canStart: !!adapter && state.operation !== 'starting' && state.uncertainty !== 'initiation' && (!state.task || isTerminal(state.task.state)),
    canCancel: !!state.task && !isTerminal(state.task.state) && state.operation !== 'cancelling',
    rotationEligible: polling.available && !state.updatesUnavailable && !!state.task && !isTerminal(state.task.state) }
}
