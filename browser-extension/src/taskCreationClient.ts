import { referenceSchema, type StartTaskRequest, type TaskOutcome, type TaskReference } from '../../frontend/src/features/apartment-search/types/task'
import { normalizeTaskError, type TaskHttpResponse } from '../../frontend/src/features/apartment-search/api/taskOutcomes'
import { log } from './initiationLedger'

export const EXTENSION_HTTP_TIMEOUT_MS = 180000
export function createTaskCreationClient(facade: string, fetcher: typeof fetch = fetch) {
  let refresh: Promise<TaskHttpResponse> | null = null
  async function request(path: string, key: string, body?: StartTaskRequest): Promise<TaskHttpResponse> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), EXTENSION_HTTP_TIMEOUT_MS)
    const started = Date.now()
    try {
      const response = await fetcher(new URL(path, facade), { method: 'POST', credentials: 'include', redirect: 'error', signal: controller.signal,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
      let data: unknown = null
      try { data = await response.json() } catch (error) { if (controller.signal.aborted) throw error }
      if (controller.signal.aborted) return { ok: false, status: 0, data: null, aborted: true }
      log('http_response', key, { operation: path, status: response.status, duration_ms: Date.now() - started })
      return { ok: response.ok, status: response.status, data }
    } catch {
      log('http_uncertain', key, { operation: path, reason: controller.signal.aborted ? 'timeout' : 'network' }, 'warn')
      return { ok: false, status: 0, data: null, ...(controller.signal.aborted ? { aborted: true } : { networkError: true }) }
    } finally { clearTimeout(timer) }
  }
  return {
    async submitCreation(intent: StartTaskRequest, reservePost: () => Promise<void>): Promise<TaskOutcome<TaskReference>> {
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
      return response.status === 202 && parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: { kind: 'invalid_response' } }
    },
  }
}
