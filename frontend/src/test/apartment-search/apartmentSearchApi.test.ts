import { createTask, getTaskStatus, cancelTask, normalizeTaskError } from '@/features/apartment-search/api/apartmentSearchApi'
import { inputSchema, referenceSchema } from '@/features/apartment-search/types/task'
import { apartmentInput, apartmentTaskBody } from '@/mocks/fixtures/apartmentTaskBodies'

afterEach(() => vi.unstubAllGlobals())

it('matches closed contracts and rejects invalid calendar dates without losing microseconds', () => {
  expect(referenceSchema.parse(apartmentTaskBody).updated_at).toBe(apartmentTaskBody.updated_at)
  expect(referenceSchema.safeParse({ ...apartmentTaskBody, updated_at: '2026-02-30T12:00:00.000001Z' }).success).toBe(false)
  expect(referenceSchema.safeParse({ ...apartmentTaskBody, updated_at: '0000-01-01T12:00:00.000001Z' }).success).toBe(false)
  expect(referenceSchema.safeParse({ ...apartmentTaskBody, revision: 1 }).success).toBe(false)
  expect(inputSchema.safeParse({ ...apartmentInput, requirements: ' ' }).success).toBe(false)
  expect(inputSchema.safeParse({ ...apartmentInput, target_sites: [] }).success).toBe(false)
  expect(inputSchema.parse({ ...apartmentInput, target_sites: [' Demo Rentals '] }).target_sites).toEqual(['Demo Rentals'])
  expect(inputSchema.safeParse({ ...apartmentInput, requirements: '🏡'.repeat(20000) }).success).toBe(true)
  expect(inputSchema.safeParse({ ...apartmentInput, requirements: '🏡'.repeat(20001) }).success).toBe(false)
})

it('uses authenticated HTTP and preserves status identity locally', async () => {
  const { task_id, ...status } = apartmentTaskBody
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(apartmentTaskBody, { status: 202 })).mockResolvedValueOnce(Response.json(status)).mockResolvedValueOnce(Response.json({ ...apartmentTaskBody, state: 'cancelled' }))
  vi.stubGlobal('fetch', fetch)
  expect((await createTask({ idempotency_key: task_id, input: apartmentInput })).ok).toBe(true)
  expect(await getTaskStatus(task_id)).toEqual({ ok: true, value: apartmentTaskBody })
  expect((await cancelTask(task_id)).ok).toBe(true)
  expect(fetch.mock.calls.every(([, options]) => options.credentials === 'include')).toBe(true)
})

it('rejects malformed success and normalizes real error envelopes', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ state: 'collecting' })))
  expect(await getTaskStatus(apartmentTaskBody.task_id)).toEqual({ ok: false, error: { kind: 'invalid_response' } })
  expect(normalizeTaskError({ ok: false, status: 503, data: { detail: { code: 'task_storage_unavailable', error: 'Unavailable' } } }).kind).toBe('unavailable')
  expect(normalizeTaskError({ ok: false, status: 409, data: { code: 'task_already_active', error: 'Active', task_id: apartmentTaskBody.task_id } }).kind).toBe('active_task')
  expect(normalizeTaskError({ ok: false, status: 422, data: { detail: [{ loc: ['body', 'input'], msg: 'Required', type: 'missing' }] } }).kind).toBe('rejected')
  expect(normalizeTaskError({ ok: false, status: 403, data: { error: 'Forbidden' } }).kind).toBe('rejected')
})
