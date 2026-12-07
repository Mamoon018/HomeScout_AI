import { z } from 'zod'
import { apiFetch, type ApiResponse } from '@/lib/apiClient'
import { referenceSchema, startSchema, statusSchema, type StartTaskRequest, type TaskFailure, type TaskOutcome, type TaskReference } from '@/features/apartment-search/types/task'

const ROOT = '/api/apartment-search/tasks'
const taskErrorSchema = z.strictObject({ code: z.string(), error: z.string(), task_id: z.uuid().optional() })
const validationErrorSchema = z.object({ detail: z.array(z.object({ loc: z.array(z.union([z.string(), z.number()])), msg: z.string(), type: z.string() })) })

/** Interpret status and body together; server error text is never rendered directly. */
export function normalizeTaskError(response: ApiResponse<unknown>): TaskFailure {
  if (response.aborted) return { kind: 'timeout' }
  if (response.networkError) return { kind: 'network' }
  if (response.status === 401) return { kind: 'unauthenticated' }
  if (response.status === 403) return { kind: 'rejected' }
  if (response.status === 422) return { kind: validationErrorSchema.safeParse(response.data).success ? 'rejected' : 'invalid_response' }
  const parsed = taskErrorSchema.safeParse(response.data)
  if (!parsed.success) {
    // The dependency can return FastAPI's HTTPException detail envelope.
    const unavailable = z.object({ detail: taskErrorSchema }).safeParse(response.data)
    return { kind: response.status === 503 && unavailable.success ? 'unavailable' : 'invalid_response' }
  }
  const { code, task_id: taskId } = parsed.data
  if (response.status === 404 && code === 'task_not_found') return { kind: 'not_found', code }
  if (response.status === 409) {
    if (code === 'task_already_active' && taskId) return { kind: 'active_task', code, taskId }
    if (code === 'terminal_task') return { kind: 'already_ended', code }
    return { kind: 'rejected', code }
  }
  return { kind: 'unavailable', code }
}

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
  const response = await apiFetch<unknown>(`${ROOT}/${encodeURIComponent(taskId)}/status`, { method: 'GET' })
  if (!response.ok) return { ok: false, error: normalizeTaskError(response) }
  const body = statusSchema.safeParse(response.data)
  return body.success && response.status === 200 ? { ok: true, value: { ...body.data, task_id: taskId } } : { ok: false, error: { kind: 'invalid_response' } }
}

export async function cancelTask(taskId: string): Promise<TaskOutcome<TaskReference>> {
  const response = await apiFetch<unknown>(`${ROOT}/${encodeURIComponent(taskId)}/cancel`, { method: 'POST' })
  if (!response.ok) return { ok: false, error: normalizeTaskError(response) }
  const body = referenceSchema.safeParse(response.data)
  return body.success && response.status === 200 && body.data.task_id === taskId ? { ok: true, value: body.data } : { ok: false, error: { kind: 'invalid_response' } }
}
