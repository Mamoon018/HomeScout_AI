import { z } from 'zod'
import type { TaskFailure } from '../types/task'

export type TaskHttpResponse = { ok: boolean; status: number; data: unknown; aborted?: boolean; networkError?: boolean }
const taskErrorSchema = z.strictObject({ code: z.string(), error: z.string(), task_id: z.uuid().optional() })
const validationErrorSchema = z.object({ detail: z.array(z.object({ loc: z.array(z.union([z.string(), z.number()])), msg: z.string(), type: z.string() })) })

/** Interpret status and body together; server error text is never rendered directly. */
export function normalizeTaskError(response: TaskHttpResponse): TaskFailure {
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

