import { createTaskCreationClient } from '../../../../browser-extension/src/taskCreationClient'

const task = '22345678-1234-4234-8234-123456789012', key = '12345678-1234-4234-8234-123456789012'
const content = { kind: 'queue' as const, entries: [] }
const ack = { task_id: task, kind: 'queue', saved: true, successful: 0, failed: 0 }
beforeEach(() => { vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => vi.restoreAllMocks())
it('confirms saves using the task and operation kind without queue metadata', async () => {
  const fetcher = vi.fn(async () => Response.json(ack))
  const result = await createTaskCreationClient('https://localhost:5173', fetcher).saveCollection(task, key, content)
  expect(result).toEqual(ack)
  const body = JSON.parse((fetcher.mock.calls[0] as unknown as [URL, RequestInit])[1].body as string)
  expect(body).toEqual(content)
  expect(body).not.toHaveProperty('fingerprint')
  const entries = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(String(line)))
  expect(entries.every(entry => entry.trace_id === task && entry.task_id === task && entry.timestamp)).toBe(true)
  expect(entries.at(-1).event).toBe('apartment.extension.collection_save_ack_validated')
})
it.each([{ task_id: key }, { kind: 'data' }, { saved: false }])('rejects mismatched acknowledgements: %j', async change => {
  const fetcher = vi.fn(async () => Response.json({ ...ack, ...change }))
  await expect(createTaskCreationClient('https://localhost:5173', fetcher).saveCollection(task, key, content)).rejects.toThrow('SAVE_NOT_CONFIRMED')
})
