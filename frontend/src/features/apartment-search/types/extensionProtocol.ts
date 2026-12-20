import { z } from 'zod'
import { referenceSchema, reservationSchema, inputSchema } from './task'
import { TARGET_SITES } from './targetSite'

export const SESSION_INTENT_KEY = 'homescout.apartment.initiation.v1'
export const MAX_ENVELOPE_BYTES = 256 * 1024
export const failureSchema = z.strictObject({
  kind: z.enum(['network', 'timeout', 'unauthenticated', 'rejected', 'active_task', 'already_ended', 'not_found', 'unavailable', 'invalid_response', 'extension_unavailable']),
  code: z.string().max(100).optional(), taskId: z.uuid().optional(),
})
export const outcomeSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), value: referenceSchema }),
  z.strictObject({ ok: z.literal(false), error: failureSchema }),
])
const version = z.literal(1)
export const inboundSchema = z.discriminatedUnion('kind', [
  z.strictObject({ protocol_version: version, kind: z.literal('initiate'), intent: reservationSchema }),
  z.strictObject({ protocol_version: version, kind: z.literal('recover'), key: z.uuid(), resume: z.boolean() }),
  z.strictObject({ protocol_version: version, kind: z.literal('received'), key: z.uuid(), task_id: z.uuid(), confirmation: z.literal(true), input: inputSchema.extend({ target_sites: z.tuple([z.enum(TARGET_SITES)]) }) }),
])
export const captureRecordSchema = z.strictObject({
  task_id: z.uuid(), ss_id: z.uuid(), status: z.enum(['pending', 'capturing', 'completed', 'failed']),
  target_site: z.enum(TARGET_SITES), tab_id: z.number().int().optional(),
  annotated_screenshot: z.string().startsWith('data:image/png;base64,').optional(),
  compact_element_map_file: z.string(), error: z.string().optional(),
})
export type CaptureRecord = z.infer<typeof captureRecordSchema>
export const captureDeliverySchema = z.strictObject({ protocol_version: version, kind: z.literal('capture'), key: z.uuid(), record: captureRecordSchema })
export type CaptureDelivery = z.infer<typeof captureDeliverySchema>
export const captureErrorSchema = z.strictObject({ protocol_version: version, kind: z.literal('capture_error'), key: z.uuid(), task_id: z.uuid(), error: z.string() })
export const confirmationSchema = z.strictObject({ protocol_version: version, kind: z.literal('confirmation'), key: z.uuid(), outcome: outcomeSchema })
export type BrowserEnvelope = z.infer<typeof inboundSchema>
export type ConfirmationDelivery = z.infer<typeof confirmationSchema>
export const recordSchema = z.strictObject({
  intent: reservationSchema, origin: z.url(), tabId: z.number().int().nonnegative(),
  phase: z.enum(['accepted', 'submitting', 'uncertain', 'confirmed', 'rejected']),
  reference: referenceSchema.nullable(), received: z.boolean(), outcome: outcomeSchema.nullable(),
  submissions: z.number().int().min(0).max(4), deliveries: z.number().int().min(0).max(4),
  nextDue: z.number().finite().nonnegative(), recovery: z.enum(['active', 'suspended', 'exhausted']),
}).superRefine((record, context) => {
  if ((record.phase === 'confirmed') !== (record.reference !== null) || (record.received && !record.reference) ||
      (record.reference && (!record.outcome?.ok || JSON.stringify(record.outcome.value) !== JSON.stringify(record.reference))) ||
      (!record.reference && record.outcome?.ok)) context.addIssue({ code: 'custom', message: 'Inconsistent initiation record' })
})
export type InitiationRecord = z.infer<typeof recordSchema>
export class ExtensionBoundaryError extends Error {
  readonly code: string
  readonly stage: string
  constructor(code: string, stage: string) { super(code); this.name = 'ExtensionBoundaryError'; this.code = code; this.stage = stage }
}
export function validateEnvelope(raw: unknown): BrowserEnvelope {
  let serialized: string
  try { serialized = JSON.stringify(raw) } catch { throw new ExtensionBoundaryError('invalid_message', 'protocol') }
  if (!serialized || new TextEncoder().encode(serialized).length > MAX_ENVELOPE_BYTES) throw new ExtensionBoundaryError('message_too_large', 'protocol')
  const parsed = inboundSchema.safeParse(raw)
  if (!parsed.success) throw new ExtensionBoundaryError('invalid_message', 'protocol')
  return parsed.data
}
