import { createTaskCreationClient } from '../../../../browser-extension/src/taskCreationClient'
import { BackendTaskEndedError } from '../../../../browser-extension/src/taskDirective'

const task_id = '22345678-1234-4234-8234-123456789012'
const key = '12345678-1234-4234-8234-123456789012'
const updated_at = '2026-12-21T00:00:00.000001Z'
beforeEach(() => vi.spyOn(console, 'info').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

it.each(['stalled', 'cancelled', 'completed', 'failed'] as const)('preserves the authoritative %s state with its stop directive', async state => {
  const directive = { directive: 'stop', state, updated_at }
  const fetcher = vi.fn(async () => Response.json(directive))
  const client = createTaskCreationClient('https://localhost:8443', fetcher)
  expect(await client.reportWorking(task_id, key)).toBe('stop')
  expect(client.getTaskDirective(task_id)).toEqual(directive)
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('does not treat malformed or failed responses as an authoritative backend stop', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ directive: 'stop' }))
    .mockResolvedValueOnce(Response.json({ directive: 'stop', state: 'stalled', updated_at }, { status: 503 }))
  const client = createTaskCreationClient('https://localhost:8443', fetcher)
  expect(await client.reportWorking(task_id, key)).toBe('unavailable')
  expect(await client.reportWorking(task_id, key)).toBe('unavailable')
  expect(client.getTaskDirective(task_id)).toBeUndefined()
})

it('classifies a terminal 409 as nonretryable and sends only one request', async () => {
  const fetcher = vi.fn(async () => Response.json({ code: 'terminal_task', task_id }, { status: 409 }))
  const client = createTaskCreationClient('https://localhost:8443', fetcher)
  await expect(client.reportStuck(task_id, key, { ss_id: key, phase: 'filtering', reason: 'Local blocker' })).rejects.toBeInstanceOf(BackendTaskEndedError)
  expect(fetcher).toHaveBeenCalledTimes(1)
})
