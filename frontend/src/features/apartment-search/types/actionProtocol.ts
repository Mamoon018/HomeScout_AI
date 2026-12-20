import { z } from 'zod'

export const ACTION_PATH = '/api/apartment-search/ui-agent-action'
export const ACTION_LIMITS = { header: 64 * 1024, image: 8 * 1024 * 1024, map: 2 * 1024 * 1024 }
const identity = { task_id: z.uuid(), ss_id: z.uuid() }
export const actionKeys = ['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space'] as const
export const isActionKey = (key: string) => {
  const characters = Array.from(key)
  const point = characters[0]?.codePointAt(0) ?? 0
  return (actionKeys as readonly string[]).includes(key) || (characters.length === 1 && point >= 32 && point !== 127)
}
export function isNavigationUrl(value: string) {
  try {
    const url = new URL(value)
    return /^https?:\/\//i.test(value) && !/[\s\\]/.test(value) && !!url.hostname && !url.username && !url.password
  } catch { return false }
}
const actionFields = ['element_id', 'text', 'value', 'key', 'direction', 'pixels', 'url', 'listing_element_ids', 'evidence'] as const
export const progressAssessmentSchema = z.strictObject({ previous_ss_id: z.uuid(), status: z.enum(['progress', 'no_progress', 'uncertain']), reason: z.string().min(1).max(500) })
export const saveAckSchema = z.strictObject({ task_id: z.uuid(), kind: z.enum(['queue', 'data']),
  saved: z.literal(true), successful: z.number().int().min(0), failed: z.number().int().min(0) })
export const uiActionSchema = z.strictObject({ type: z.literal('action'), ...identity,
  action: z.enum(['type', 'click', 'select', 'press', 'scroll', 'navigate', 'back', 'filters_ready', 'queue_listings', 'queue_complete', 'pause', 'stop_stuck']),
  element_id: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullish(),
  text: z.string().max(20000).nullish(), value: z.string().max(20000).nullish(),
  key: z.string().refine(isActionKey, 'Unsupported key').nullish(),
  direction: z.enum(['up', 'down']).nullish(), pixels: z.number().int().min(1).max(5000).nullish(),
  url: z.string().max(8192).refine(isNavigationUrl, 'Expected an absolute HTTP(S) URL without credentials').nullish(),
  listing_element_ids: z.array(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)).min(1).max(1000).refine(ids => new Set(ids).size === ids.length).nullish(),
  assessment: progressAssessmentSchema.nullish(),
  evidence: z.enum(['end_marker', 'zero_results', 'total_reconciled']).nullish(),
  expected_total: z.number().int().min(0).max(1000).nullish(),
  input_ss_ids: z.array(z.uuid()).min(1).max(2).nullish(),
}).superRefine((message, context) => {
  const required: Record<UIActionName, readonly typeof actionFields[number][]> = {
    type: ['element_id', 'text'], click: ['element_id'], select: ['element_id', 'value'],
    press: ['element_id', 'key'], scroll: ['direction', 'pixels'], navigate: ['url'], back: [],
    filters_ready: [], queue_listings: ['listing_element_ids'], queue_complete: ['text', 'evidence'], pause: ['text'], stop_stuck: ['text'],
  }
  for (const field of actionFields) {
    const present = message[field] != null
    if (required[message.action].includes(field) && !present) context.addIssue({ code: 'custom', path: [field], message: `Required for ${message.action}` })
    if (present && !required[message.action].includes(field) && !(message.action === 'scroll' && field === 'element_id')) context.addIssue({ code: 'custom', path: [field], message: `Not used by ${message.action}; send null or omit it` })
  }
  if (message.expected_total != null && message.action !== 'queue_complete') context.addIssue({ code: 'custom', message: 'Unexpected expected_total' })
  if (['pause', 'stop_stuck', 'queue_complete'].includes(message.action) && !message.text?.trim()) context.addIssue({ code: 'custom', message: 'Control decisions require an explanation' })
})
type UIActionName = 'type' | 'click' | 'select' | 'press' | 'scroll' | 'navigate' | 'back' | 'filters_ready' | 'queue_listings' | 'queue_complete' | 'pause' | 'stop_stuck'
export type UIAction = z.infer<typeof uiActionSchema>
export const serverMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), task_id: z.uuid(), connection_id: z.uuid() }),
  z.strictObject({ type: z.literal('ping'), task_id: z.uuid(), ping_id: z.uuid() }),
  z.strictObject({ type: z.literal('ack'), ...identity }),
  uiActionSchema,
  z.strictObject({ type: z.literal('reject'), task_id: z.uuid().nullable(), ss_id: z.uuid().nullable(), reason: z.string().max(100) }),
  z.strictObject({ type: z.literal('error'), task_id: z.uuid().nullable(), ss_id: z.uuid().nullable(), reason: z.string().max(100), retryable: z.boolean() }),
])
export const actionDeliverySchema = z.strictObject({ protocol_version: z.literal(1), kind: z.literal('ui_action'),
  key: z.uuid(), ...identity, status: z.enum(['sending', 'acknowledged', 'executed', 'failed', 'uncertain']),
  action: uiActionSchema.optional(), reason: z.string().max(200).optional(), terminal: z.boolean().optional() })
export type ActionDelivery = z.infer<typeof actionDeliverySchema>
export type DeliveryRecord = { task_id: string; ss_id: string; attempts: number; acknowledged: boolean; nextDue: number;
  resumeAttempts?: number;
  terminalReason?: string;
  execution?: 'executing' | 'executed' | 'failed' | 'uncertain'; action?: UIAction; reason?: string }
