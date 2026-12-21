import { referenceSchema, type TaskReservation, type TaskOutcome, type TaskReference } from '../../frontend/src/features/apartment-search/types/task'
import { normalizeTaskError, type TaskHttpResponse } from '../../frontend/src/features/apartment-search/api/taskOutcomes'
import { log } from './initiationLedger'
import { saveAckSchema } from '../../frontend/src/features/apartment-search/types/actionProtocol'
import type { SaveAck } from './queueDiscovery'
import { BackendTaskEndedError, taskDirectiveSchema, type TaskDirective } from './taskDirective'

export const EXTENSION_HTTP_TIMEOUT_MS = 180000
export function createTaskCreationClient(facade: string, fetcher: typeof fetch = fetch) {
  let refresh: Promise<TaskHttpResponse> | null = null
  const directives = new Map<string, TaskDirective>()
  async function request(path: string, key: string, body?: unknown, timeoutMs = EXTENSION_HTTP_TIMEOUT_MS): Promise<TaskHttpResponse> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const started = Date.now()
    const eventPrefix = path === '/auth/refresh' ? 'backend_session_refresh' : path.endsWith('/extension') ? 'backend_task_progress' : path.endsWith('/save') ? 'backend_collection_save' : path.endsWith('/stuck') ? 'backend_task_stop' : 'backend_task_creation'
    const task_id = path.match(/\/tasks\/([^/]+)/)?.[1]
    try {
      log(`${eventPrefix}_request_sending`, key, { task_id, method: 'POST', endpoint: path, api_origin: facade })
      const response = await fetcher(new URL(path, facade), { method: 'POST', credentials: 'include', redirect: 'error', signal: controller.signal,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
      let data: unknown = null
      try { data = await response.json() } catch (error) { if (controller.signal.aborted) throw error }
      if (controller.signal.aborted) return { ok: false, status: 0, data: null, aborted: true }
      log(`${eventPrefix}_http_response_received`, key, { task_id, endpoint: path, http_status: response.status, duration_ms: Date.now() - started })
      return { ok: response.ok, status: response.status, data }
    } catch {
      log(`${eventPrefix}_${controller.signal.aborted ? 'request_timed_out' : 'network_failed'}`, key, { task_id, endpoint: path, duration_ms: Date.now() - started }, 'warn')
      return { ok: false, status: 0, data: null, ...(controller.signal.aborted ? { aborted: true } : { networkError: true }) }
    } finally { clearTimeout(timer) }
  }
  async function authenticatedRequest(path: string, key: string, body: unknown) {
    let response = await request(path, key, body)
    if (response.status === 401 && (response.data as { code?: string } | null)?.code === 'token_expired') {
      refresh ??= request('/auth/refresh', key, undefined, 10000).finally(() => { refresh = null })
      if ((await refresh).ok) response = await request(path, key, body)
    }
    return response
  }
  return {
    async saveCollection(taskId: string, key: string, content: { kind: 'queue' | 'data'; [field: string]: unknown }): Promise<SaveAck> {
      const response = await authenticatedRequest(`/api/apartment-search/tasks/${taskId}/save`, key, content)
      const parsed = saveAckSchema.safeParse(response.data)
      if (!response.ok || !parsed.success || parsed.data.task_id !== taskId || parsed.data.kind !== content.kind) {
        log('collection_save_ack_rejected', key, { task_id: taskId, kind: content.kind, http_status: response.status, schema_valid: parsed.success }, 'warn')
        throw new Error('SAVE_NOT_CONFIRMED')
      }
      log('collection_save_ack_validated', key, { task_id: taskId, kind: content.kind, successful: parsed.data.successful, failed: parsed.data.failed })
      return parsed.data
    },
    async reportStuck(taskId: string, key: string, body: { ss_id: string; phase: string; reason: string }) {
      const response = await authenticatedRequest(`/api/apartment-search/tasks/${taskId}/stuck`, key, body)
      if (response.status === 409 && (response.data as { code?: string } | null)?.code === 'terminal_task') {
        throw new BackendTaskEndedError()
      }
      const parsed = referenceSchema.safeParse(response.data)
      if (!response.ok || !parsed.success || parsed.data.task_id !== taskId || parsed.data.state !== 'failed') throw new Error('STUCK_NOT_CONFIRMED')
      return parsed.data
    },
    async refreshSession(key: string) {
      refresh ??= request('/auth/refresh', key, undefined, 10000).finally(() => { refresh = null })
      return (await refresh).ok
    },
    async reportWorking(taskId: string, key: string, stage = 'Preparing UI action'): Promise<'continue' | 'stop' | 'unavailable'> {
      const path = `/api/apartment-search/tasks/${taskId}/extension`
      let response = await request(path, key, { status: 'working', stage }, 10000)
      if (response.status === 401 && (response.data as { code?: string } | null)?.code === 'token_expired') {
        refresh ??= request('/auth/refresh', key, undefined, 10000).finally(() => { refresh = null })
        if ((await refresh).ok) response = await request(path, key, { status: 'working', stage }, 10000)
      }
      const parsed = taskDirectiveSchema.safeParse(response.data)
      if (!response.ok || !parsed.success) return 'unavailable'
      directives.set(taskId, parsed.data)
      log('backend_task_directive_received', key, { task_id: taskId, directive: parsed.data.directive, state: parsed.data.state, updated_at: parsed.data.updated_at })
      return parsed.data.directive === 'wait' ? 'unavailable' : parsed.data.directive
    },
    getTaskDirective(taskId: string) { return directives.get(taskId) },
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
