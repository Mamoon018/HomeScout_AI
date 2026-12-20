import { validateEnvelope, recordSchema } from '@/features/apartment-search/types/extensionProtocol'
import { startSchema } from '@/features/apartment-search/types/task'

const intent = { idempotency_key: '12345678-1234-4234-8234-123456789012', input: { version: 1, requirements: 'Near a tram', target_sites: [' Site '] } }
it('accepts existing code-point bounds and normalizes sites once', () => {
  const parsed = validateEnvelope({ protocol_version: 1, kind: 'initiate', intent })
  expect(parsed.kind === 'initiate' && parsed.intent.input?.target_sites).toEqual(['Site'])
  expect(startSchema.safeParse({ ...intent, input: { ...intent.input, requirements: '😀'.repeat(20000) } }).success).toBe(true)
  expect(startSchema.safeParse({ ...intent, input: { ...intent.input, requirements: '😀'.repeat(20001) } }).success).toBe(false)
})
it.each([
  { protocol_version: 2, kind: 'initiate', intent },
  { protocol_version: 1, kind: 'initiate', intent, tabId: 7 },
  { protocol_version: 1, kind: 'recover', key: intent.idempotency_key, resume: false, url: 'https://evil.invalid' },
  { protocol_version: 1, kind: 'initiate', intent: { ...intent, input: { ...intent.input, requirements: 'x'.repeat(300000) } } },
  { protocol_version: 1, kind: 'received', key: intent.idempotency_key, task_id: intent.idempotency_key },
  { protocol_version: 1, kind: 'received', key: intent.idempotency_key, task_id: intent.idempotency_key, confirmation: true, input: { ...intent.input, target_sites: ['https://www.apartments.com/', 'https://evil.invalid'] } },
  { protocol_version: 1, kind: 'received', key: intent.idempotency_key, task_id: intent.idempotency_key, confirmation: true, input: { ...intent.input, target_sites: ['https://evil.invalid'] } },
])('rejects malformed or oversized envelopes before side effects', raw => expect(() => validateEnvelope(raw)).toThrow())
it('rejects partial persisted confirmation', () => {
  expect(recordSchema.safeParse({ intent, origin: 'https://localhost:5173', tabId: 1, phase: 'confirmed', reference: null, received: true,
    outcome: null, submissions: 1, deliveries: 0, nextDue: 0, recovery: 'active' }).success).toBe(false)
})

it('accepts one WG-Gesucht target in the task receipt', () => {
  const receipt = { protocol_version: 1, kind: 'received', key: intent.idempotency_key, task_id: intent.idempotency_key, confirmation: true,
    input: { ...intent.input, target_sites: ['https://www.wg-gesucht.de/'] } }
  expect(validateEnvelope(receipt)).toEqual(receipt)
  expect(() => validateEnvelope({ ...receipt, input: { ...receipt.input, target_sites: ['https://www.wg-gesucht.de/', 'https://www.apartments.com/'] } })).toThrow()
})
