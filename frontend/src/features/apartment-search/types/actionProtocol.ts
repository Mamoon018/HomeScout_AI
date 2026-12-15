import { z } from 'zod'

export const ACTION_PATH = '/api/apartment-search/ui-agent-action'
export const ACTION_LIMITS = { header: 64 * 1024, image: 8 * 1024 * 1024, map: 2 * 1024 * 1024 }
const identity = { task_id: z.uuid(), ss_id: z.uuid() }
export const uiActionSchema = z.strictObject({ type: z.literal('action'), ...identity,
  action: z.literal('type'), element_id: z.number().int().nonnegative(), text: z.string().min(1).max(20000) })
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
