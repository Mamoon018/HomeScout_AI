import { z } from 'zod'

/** Wire source of truth: backend/src/schemas/apartment_search_sites.py. */
export const taskStateSchema = z.enum(['created', 'collecting', 'waiting_for_user', 'analyzing', 'completed', 'failed', 'stalled', 'cancelled'])
// Python string bounds count Unicode code points, not UTF-16 code units.
const boundedText = (limit: number) => z.string().refine((value) => Array.from(value).length <= limit)
export const inputSchema = z.strictObject({
  version: z.literal(1),
  requirements: boundedText(20000).refine((value) => value.trim().length > 0),
  target_sites: z.array(z.string().trim().min(1).refine((value) => Array.from(value).length <= 200)).min(1).max(20),
})
const timestampSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/).refine((value) => {
  const date = new Date(value)
  return value.slice(0, 4) !== '0000' && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19)
}, 'Invalid UTC timestamp')
export const statusSchema = z.strictObject({ state: taskStateSchema, stage: boundedText(500).nullable(), updated_at: timestampSchema })
/** Wire contract: backend ExtensionDirective; shared by extension progress consumers. */
export const extensionDirectiveSchema = z.strictObject({ directive: z.enum(['continue', 'wait', 'stop']), state: taskStateSchema, updated_at: timestampSchema })
export type TaskDirective = z.infer<typeof extensionDirectiveSchema>
export const referenceSchema = statusSchema.extend({ task_id: z.uuid() })
export const startSchema = z.strictObject({ idempotency_key: z.uuid(), input: inputSchema })
// Task reservation precedes delivery of the user's brief in the receipt.
export const reservationSchema = z.strictObject({ idempotency_key: z.uuid(), input: inputSchema.optional() })
export type TaskState = z.infer<typeof taskStateSchema>
export type TaskInputSnapshot = z.infer<typeof inputSchema>
export type StartTaskRequest = z.infer<typeof startSchema>
export type TaskReservation = z.infer<typeof reservationSchema>
export type TaskReference = z.infer<typeof referenceSchema>
export type InitiationIntent = StartTaskRequest
export type TaskFailure = { kind: 'network' | 'timeout' | 'unauthenticated' | 'rejected' | 'active_task' | 'already_ended' | 'not_found' | 'unavailable' | 'invalid_response' | 'extension_unavailable'; code?: string; taskId?: string }
export type TaskOutcome<T> = { ok: true; value: T } | { ok: false; error: TaskFailure }
export type ConfirmationDelivery = { key: string; outcome: TaskOutcome<TaskReference> }
export type ExtensionInitiationAdapter = {
  /** Successful confirmations are adopted by the subscription, not the request promise. */
  confirmationDelivery?: 'subscription'
  initiate(intent: InitiationIntent): Promise<TaskOutcome<TaskReference>>
  recover?(intent: InitiationIntent, resume: boolean): Promise<TaskOutcome<TaskReference>>
  subscribe?(listener: (delivery: ConfirmationDelivery) => void): () => void
  acknowledge?(key: string, taskId: string): void
  disconnect?(): void
  subscribeCapture?(listener: (event: import('./extensionProtocol').CaptureDelivery) => void): () => void
  subscribeCaptureError?(listener: (event: { key: string; task_id: string; error: string }) => void): () => void
  subscribeAction?(listener: (event: import('./actionProtocol').ActionDelivery) => void): () => void
}
export type TaskApi = {
  getTaskStatus(taskId: string): Promise<TaskOutcome<TaskReference>>
  cancelTask(taskId: string): Promise<TaskOutcome<TaskReference>>
}
export type StageOccurrence = { key: number; stage: string; status: 'current' | 'completed' | 'stopped' | 'interrupted' }
export type TaskUiState = {
  intent: InitiationIntent | null
  task: TaskReference | null
  operation: 'idle' | 'starting' | 'cancelling' | 'uncertain'
  uncertainty: 'initiation' | 'cancellation' | null
  error: TaskFailure | null
  updatesUnavailable: boolean
  occurrences: StageOccurrence[]
  nextOccurrence: number
}
export const isTerminal = (state: TaskState) => ['completed', 'failed', 'stalled', 'cancelled'].includes(state)
