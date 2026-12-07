import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import * as apartmentApi from '@/features/apartment-search/api/apartmentSearchApi'
import { inputSchema, isTerminal, referenceSchema, type ExtensionInitiationAdapter, type InitiationIntent, type TaskApi, type TaskFailure, type TaskInputSnapshot, type TaskOutcome, type TaskReference } from '@/features/apartment-search/types/task'
import { compareSnapshot, initialTaskState, taskReducer, type TaskAction } from '@/features/apartment-search/utils/taskState'
import { useTaskPolling, type PollingTarget } from '@/features/apartment-search/hooks/useTaskPolling'

type Options = { adapter?: ExtensionInitiationAdapter; api?: TaskApi; onUnauthenticated?: () => void; initiationTimeoutMs?: number }
const uncertainCreation = (error: TaskFailure) => ['network', 'timeout', 'unavailable', 'invalid_response'].includes(error.kind)

/** Own actions and guards; every response feeds the same acceptance path. */
export function useApartmentSearch({ adapter, api = apartmentApi, onUnauthenticated, initiationTimeoutMs = 30000 }: Options = {}) {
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

  const runIntent = useCallback(async (intent: InitiationIntent, token: number) => {
    const call = ++invocation.current
    let result: TaskOutcome<TaskReference>
    try {
      result = await Promise.race([
        adapter ? adapter.initiate(intent) : Promise.resolve({ ok: false as const, error: { kind: 'extension_unavailable' as const } }),
        new Promise<TaskOutcome<TaskReference>>((resolve) => {
          deadlineTimer.current = setTimeout(() => resolve({ ok: false, error: { kind: 'timeout' } }), initiationTimeoutMs)
        }),
      ])
    } catch { result = { ok: false, error: { kind: 'unavailable' } } }
    finally {
      if (deadlineTimer.current) clearTimeout(deadlineTimer.current)
      deadlineTimer.current = null
    }
    if (!alive.current || generation.current !== token || invocation.current !== call) return
    startGuard.current = false
    if (result.ok) {
      const parsed = referenceSchema.safeParse(result.value)
      if (!parsed.success) result = { ok: false, error: { kind: 'invalid_response' } }
      else {
        acceptSnapshot(parsed.data, token)
        setTarget({ taskId: parsed.data.task_id, generation: token })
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
      const uncertainty = uncertainCreation(result.error) ? 'initiation' : undefined
      if (uncertainty) console.warn('apartment.initiation_unconfirmed', { idempotency_key: intent.idempotency_key, reason: result.error.kind })
      send({ type: 'failure', error: result.error, uncertainty })
      if (result.error.kind === 'unauthenticated') failAuth()
    }
  }, [adapter, initiationTimeoutMs, acceptSnapshot, polling, send, failAuth])

  const start = useCallback(async (input: TaskInputSnapshot) => {
    const current = latest.current
    if (startGuard.current || current.operation === 'starting' || current.uncertainty === 'initiation' || (current.task && !isTerminal(current.task.state))) return
    const parsed = inputSchema.safeParse(input)
    if (!parsed.success) { send({ type: 'failure', error: { kind: 'rejected' } }); return }
    startGuard.current = true
    generation.current++
    setTarget(null)
    const intent = { idempotency_key: crypto.randomUUID(), input: parsed.data }
    send({ type: 'start', intent })
    await runIntent(intent, generation.current)
  }, [runIntent, send])
  const retryInitiation = useCallback(async () => {
    if (startGuard.current || !latest.current.intent || latest.current.uncertainty !== 'initiation') return
    startGuard.current = true
    send({ type: 'retry' })
    await runIntent(latest.current.intent, generation.current)
  }, [runIntent, send])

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

  return { state, start, retryInitiation, cancel,
    canStart: !!adapter && state.operation !== 'starting' && state.uncertainty !== 'initiation' && (!state.task || isTerminal(state.task.state)),
    canCancel: !!state.task && !isTerminal(state.task.state) && state.operation !== 'cancelling',
    rotationEligible: polling.available && !state.updatesUnavailable && !!state.task && !isTerminal(state.task.state) }
}
