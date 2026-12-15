import { referenceSchema, type TaskReservation, type TaskOutcome, type TaskReference } from '../../frontend/src/features/apartment-search/types/task'
import { normalizeTaskError, type TaskHttpResponse } from '../../frontend/src/features/apartment-search/api/taskOutcomes'
import { log } from './initiationLedger'

export const EXTENSION_HTTP_TIMEOUT_MS = 180000
export function createTaskCreationClient(facade: string, fetcher: typeof fetch = fetch) {
  let refresh: Promise<TaskHttpResponse> | null = null
  async function request(path: string, key: string, body?: unknown, timeoutMs = EXTENSION_HTTP_TIMEOUT_MS): Promise<TaskHttpResponse> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const started = Date.now()
    const eventPrefix = path === '/auth/refresh' ? 'backend_session_refresh' : path.endsWith('/extension') ? 'backend_task_progress' : 'backend_task_creation'
    try {
      log(`${eventPrefix}_request_sending`, key, { method: 'POST', endpoint: path, api_origin: facade })
      const response = await fetcher(new URL(path, facade), { method: 'POST', credentials: 'include', redirect: 'error', signal: controller.signal,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
      let data: unknown = null
      try { data = await response.json() } catch (error) { if (controller.signal.aborted) throw error }
      if (controller.signal.aborted) return { ok: false, status: 0, data: null, aborted: true }
      log(`${eventPrefix}_http_response_received`, key, { endpoint: path, http_status: response.status, duration_ms: Date.now() - started })
      return { ok: response.ok, status: response.status, data }
    } catch {
      log(`${eventPrefix}_${controller.signal.aborted ? 'request_timed_out' : 'network_failed'}`, key, { endpoint: path, duration_ms: Date.now() - started }, 'warn')
      return { ok: false, status: 0, data: null, ...(controller.signal.aborted ? { aborted: true } : { networkError: true }) }
    } finally { clearTimeout(timer) }
  }
  return {
    async refreshSession(key: string) {
      refresh ??= request('/auth/refresh', key, undefined, 10000).finally(() => { refresh = null })
      return (await refresh).ok
    },
    async reportWorking(taskId: string, key: string): Promise<'continue' | 'stop' | 'unavailable'> {
      const path = `/api/apartment-search/tasks/${taskId}/extension`
      let response = await request(path, key, { status: 'working', stage: 'Preparing UI action' }, 10000)
      if (response.status === 401 && (response.data as { code?: string } | null)?.code === 'token_expired') {
        refresh ??= request('/auth/refresh', key, undefined, 10000).finally(() => { refresh = null })
        if ((await refresh).ok) response = await request(path, key, { status: 'working', stage: 'Preparing UI action' }, 10000)
      }
      const directive = (response.data as { directive?: string } | null)?.directive
      return response.ok && directive === 'continue' ? 'continue' : response.ok && directive === 'stop' ? 'stop' : 'unavailable'
    },
    async submitCreation(intent: TaskReservation, reservePost: () => Promise<void>): Promise<TaskOutcome<TaskReference>> {
      await reservePost()
      let response = await request('/api/apartment-search/tasks', intent.idempotency_key, intent)
      if (response.status === 401 && (response.data as { code?: string } | null)?.code === 'token_expired') {
        refresh ??= request('/auth/refresh', intent.idempotency_key).finally(() => { refresh = null })
        const refreshed = await refresh
        if (refreshed.ok) {
          await reservePost()
          response = await request('/api/apartment-search/tasks', intent.idempotency_key, intent)
        }
      }
      if (!response.ok) return { ok: false, error: normalizeTaskError(response) }
      const parsed = referenceSchema.safeParse(response.data)
      if (response.status === 202 && parsed.success) {
        log('backend_task_creation_response_validated', intent.idempotency_key, { task_id: parsed.data.task_id, state: parsed.data.state, stage: parsed.data.stage })
        return { ok: true, value: parsed.data }
      }
      log('backend_task_creation_response_invalid', intent.idempotency_key, { http_status: response.status }, 'warn')
      return { ok: false, error: { kind: 'invalid_response' } }
    },
  }
}
