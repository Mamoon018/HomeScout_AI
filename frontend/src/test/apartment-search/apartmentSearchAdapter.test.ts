import { apartmentSearchAdapter } from '@/mocks/apartmentSearchAdapter'
import { apartmentInput, apartmentTaskBody } from '@/mocks/fixtures/apartmentTaskBodies'

it('relays the captured key/input over authenticated creation and records no requirements', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json(apartmentTaskBody, { status: 202 }))
  vi.stubGlobal('fetch', fetch)
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    const intent = { idempotency_key: apartmentTaskBody.task_id, input: apartmentInput }
    expect(await apartmentSearchAdapter.initiate(intent)).toEqual({ ok: true, value: apartmentTaskBody })
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(intent)
    expect(fetch.mock.calls[0][1].credentials).toBe('include')
    expect(JSON.stringify(log.mock.calls)).not.toContain(apartmentInput.requirements)
  } finally {
    vi.unstubAllGlobals()
    log.mockRestore()
  }
})
