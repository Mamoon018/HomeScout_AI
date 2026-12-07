import { useCallback, useEffect, useRef, useState } from 'react'
import type { TaskOutcome, TaskReference } from '@/features/apartment-search/types/task'
import type { Acceptance } from '@/features/apartment-search/utils/taskState'

export type PollingTarget = { taskId: string; generation: number }
export type StatusReadReason = 'poll' | 'resume' | 'conflict' | 'consistency'
type Options = {
  target: PollingTarget | null
  enabled: boolean
  getStatus: (id: string) => Promise<TaskOutcome<TaskReference>>
  onResult: (result: TaskOutcome<TaskReference>, target: PollingTarget) => Acceptance | void
}
const eligible = () => document.visibilityState !== 'hidden' && navigator.onLine !== false

/** One pending status operation includes authentication refresh and any client retries. */
export function useTaskPolling(options: Options) {
  const optionsRef = useRef(options)
  useEffect(() => { optionsRef.current = options })
  const pending = useRef<{ target: PollingTarget; promise: Promise<TaskOutcome<TaskReference>> } | null>(null)
  const mounted = useRef(false)
  const [available, setAvailable] = useState(eligible)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const requestStatus = useCallback(async function readStatus(reason: StatusReadReason, requested?: PollingTarget): Promise<TaskOutcome<TaskReference> | null> {
    const target = requested ?? optionsRef.current.target
    if (!target || !mounted.current || !eligible()) return null
    const existing = pending.current
    if (existing) {
      if (existing.target.taskId === target.taskId && existing.target.generation === target.generation) return existing.promise
      await existing.promise
      if (!mounted.current) return null
      return readStatus(reason, target)
    }
    const promise = (async (): Promise<TaskOutcome<TaskReference>> => {
      try { return await optionsRef.current.getStatus(target.taskId) }
      catch { return { ok: false, error: { kind: 'unavailable' } } }
    })()
    const entry = { target, promise }
    pending.current = entry
    const result = await promise
    if (pending.current === entry) pending.current = null
    if (!mounted.current) return result
    const acceptance = optionsRef.current.onResult(result, target)
    if (acceptance === 'inconsistent' && reason !== 'consistency') return readStatus('consistency', target)
    return result
  }, [])

  const taskId = options.target?.taskId
  const generation = options.target?.generation
  useEffect(() => {
    const resume = () => {
      const online = eligible()
      setAvailable(online)
      if (online && optionsRef.current.enabled) void requestStatus('resume')
    }
    window.addEventListener('online', resume)
    window.addEventListener('offline', resume)
    document.addEventListener('visibilitychange', resume)
    if (options.enabled) void requestStatus('poll')
    const timer = options.enabled ? window.setInterval(() => {
      if (!pending.current && eligible()) void requestStatus('poll')
    }, 10000) : undefined
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', resume)
      window.removeEventListener('offline', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [taskId, generation, options.enabled, requestStatus])

  return { requestStatus, available }
}
