import { apiFetch } from '@/lib/apiClient'
import { referenceSchema, startSchema, statusSchema, type StartTaskRequest, type TaskOutcome, type TaskReference } from '@/features/apartment-search/types/task'
import { normalizeTaskError } from './taskOutcomes'
export { normalizeTaskError } from './taskOutcomes'

const ROOT = '/api/apartment-search/tasks'
/** Creation is consumed by the extension adapter, never directly by the page. */
export async function createTask(request: StartTaskRequest): Promise<TaskOutcome<TaskReference>> {
  const parsed = startSchema.safeParse(request)
  if (!parsed.success) return { ok: false, error: { kind: 'rejected' } }
  const response = await apiFetch<unknown>(ROOT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(parsed.data) })
  if (!response.ok) return { ok: false, error: normalizeTaskError(response) }
  const body = referenceSchema.safeParse(response.data)
  return body.success && response.status === 202 ? { ok: true, value: body.data } : { ok: false, error: { kind: 'invalid_response' } }
}

export async function getTaskStatus(taskId: string): Promise<TaskOutcome<TaskReference>> {
  const response = await apiFetch<unknown>(`${ROOT}/${encodeURIComponent(taskId)}/status`, { method: 'GET' }, { totalTimeoutMs: 30000 })
  if (!response.ok) return { ok: false, error: normalizeTaskError(response) }
  const body = statusSchema.safeParse(response.data)
  return body.success && response.status === 200 ? { ok: true, value: { ...body.data, task_id: taskId } } : { ok: false, error: { kind: 'invalid_response' } }
}

export async function cancelTask(taskId: string): Promise<TaskOutcome<TaskReference>> {
  const response = await apiFetch<unknown>(`${ROOT}/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' }, { totalTimeoutMs: 30000 })
  if (!response.ok) return { ok: false, error: normalizeTaskError(response) }
  const body = referenceSchema.safeParse(response.data)
  return body.success && response.status === 200 && body.data.task_id === taskId ? { ok: true, value: body.data } : { ok: false, error: { kind: 'invalid_response' } }
}
