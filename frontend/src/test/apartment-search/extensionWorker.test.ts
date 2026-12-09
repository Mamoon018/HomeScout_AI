/// <reference types="chrome" />
import { startExtension, validateSender } from '../../../../browser-extension/src/serviceWorker'
import { createTaskCreationClient } from '../../../../browser-extension/src/taskCreationClient'
import { RECORD_PREFIX } from '../../../../browser-extension/src/initiationLedger'

const key = '12345678-1234-4234-8234-123456789012'
const task = { task_id: '22345678-1234-4234-8234-123456789012', state: 'collecting', stage: 'Collecting', updated_at: '2026-12-08T12:00:00.123456Z' }
const intent = { idempotency_key: key, input: { version: 1 as const, requirements: 'Near a tram', target_sites: ['Site'] } }
function event<T extends (...args: never[]) => unknown>() {
  const listeners: T[] = []
  return { addListener: (listener: T) => listeners.push(listener), emit: (...args: Parameters<T>) => { for (const listener of listeners) listener(...args) } }
}
function fixture() {
  const records: Record<string, unknown> = {}
  const alarms = new Map<string, chrome.alarms.Alarm>()
  const onConnectExternal = event<(port: chrome.runtime.Port) => void>()
  const onAlarm = event<(alarm: chrome.alarms.Alarm) => void>()
  const session = {
    get: vi.fn(async (name: string | null) => structuredClone(name ? { [name]: records[name] } : records)),
    set: vi.fn(async (data: Record<string, unknown>) => { Object.assign(records, structuredClone(data)) }),
    setAccessLevel: vi.fn(async () => undefined),
  }
  const api = { runtime: { onConnectExternal }, storage: { session }, alarms: {
    onAlarm, get: vi.fn(async (name: string) => alarms.get(name)),
    create: vi.fn(async (name: string, value: { when: number }) => { alarms.set(name, { name, scheduledTime: value.when, persistAcrossSessions: false }) }),
    clear: vi.fn(async (name: string) => alarms.delete(name)),
  } } as unknown as typeof chrome
  function port(tabId = 7, documentId = 'document-one') {
    const onMessage = event<(value: unknown) => void>()
    const onDisconnect = event<() => void>()
    const value = { sender: { origin: 'https://localhost:5173', url: 'https://localhost:5173/apartment_search', tab: { id: tabId }, frameId: 0, documentId },
      onMessage, onDisconnect, postMessage: vi.fn(), disconnect: vi.fn() } as unknown as chrome.runtime.Port
    onConnectExternal.emit(value)
    return { value, send: onMessage.emit, disconnect: onDisconnect.emit }
  }
  return { api, records, alarms, session, port, onAlarm }
}
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve() }
const response = (body: unknown = task, status = 202) => new Response(JSON.stringify(body), { status })
beforeEach(() => { vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

it('persists and arms before HTTP, saves exact confirmation, and commits receipt before cleanup', async () => {
  const f = fixture()
  const fetcher = vi.fn(async () => {
    expect(f.records[RECORD_PREFIX + key]).toMatchObject({ phase: 'submitting', submissions: 1 })
    expect(f.alarms.has('apartment:' + key)).toBe(true)
    return response()
  })
  const worker = startExtension(f.api, ['https://localhost:5173'], 'https://localhost:5173', fetcher)
  await worker.ready
  const p = f.port()
  p.send({ protocol_version: 1, kind: 'initiate', intent }); await flush()
  expect(fetcher).toHaveBeenCalledOnce()
  expect(fetcher.mock.calls[0]).toBeDefined()
  expect(p.value.postMessage).toHaveBeenCalledWith(expect.objectContaining({ outcome: { ok: true, value: task } }))
  expect(f.records[RECORD_PREFIX + key]).toMatchObject({ reference: task, received: false })
  p.send({ protocol_version: 1, kind: 'received', key, task_id: task.task_id }); await flush()
  expect(f.records[RECORD_PREFIX + key]).toMatchObject({ received: true })
  expect(f.alarms.size).toBe(0)
})
it('shares duplicate and alarm work, and binds a reloaded document to the same live creation', async () => {
  const f = fixture(); let finish!: (value: Response) => void
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve }))
  const worker = startExtension(f.api, ['https://localhost:5173'], 'https://localhost:5173', fetcher); await worker.ready
  const first = f.port()
  first.send({ protocol_version: 1, kind: 'initiate', intent }); first.send({ protocol_version: 1, kind: 'initiate', intent }); await flush()
  f.onAlarm.emit({ name: 'apartment:' + key, scheduledTime: Date.now(), persistAcrossSessions: false }); await flush()
  const second = f.port(7, 'document-two')
  second.send({ protocol_version: 1, kind: 'recover', key, resume: false }); await flush()
  finish(response()); await flush()
  expect(fetcher).toHaveBeenCalledOnce()
  expect(first.value.postMessage).not.toHaveBeenCalled()
  expect(second.value.postMessage).toHaveBeenCalledWith(expect.objectContaining({ outcome: { ok: true, value: task } }))
  first.send({ protocol_version: 1, kind: 'received', key, task_id: task.task_id }); await flush()
  expect(f.records[RECORD_PREFIX + key]).toMatchObject({ received: false })
})
it.each(['storage', 'alarm'])('does not dispatch across a failed %s gate', async failure => {
  const f = fixture(); const fetcher = vi.fn()
  const worker = startExtension(f.api, ['https://localhost:5173'], 'https://localhost:5173', fetcher); await worker.ready
  if (failure === 'storage') f.session.set.mockRejectedValue(new Error('quota'))
  else vi.mocked(f.api.alarms.create).mockRejectedValue(new Error('alarm failure'))
  f.port().send({ protocol_version: 1, kind: 'initiate', intent }); await flush()
  expect(fetcher).not.toHaveBeenCalled()
})
it('recreates a worker and redelivers saved identity without another create', async () => {
  const f = fixture(); const fetcher = vi.fn(async () => response())
  await startExtension(f.api, ['https://localhost:5173'], 'https://localhost:5173', fetcher).ready
  f.port().send({ protocol_version: 1, kind: 'initiate', intent }); await flush()
  // A new fixture represents a fresh worker lifetime over the same session storage.
  const restarted = fixture(); Object.assign(restarted.records, structuredClone(f.records))
  await startExtension(restarted.api, ['https://localhost:5173'], 'https://localhost:5173', fetcher).ready
  const p = restarted.port(7, 'reloaded')
  p.send({ protocol_version: 1, kind: 'recover', key, resume: false }); await flush()
  expect(fetcher).toHaveBeenCalledOnce()
  expect(p.value.postMessage).toHaveBeenCalledWith(expect.objectContaining({ outcome: { ok: true, value: task } }))
})
it('bounds uncertain replay and preserves exhaustion across worker reinitialization', async () => {
  const f = fixture(); const fetcher = vi.fn(async () => { throw new TypeError('offline') })
  const worker = startExtension(f.api, ['https://localhost:5173'], 'https://localhost:5173', fetcher); await worker.ready
  f.port().send({ protocol_version: 1, kind: 'initiate', intent }); await flush()
  for (let i = 0; i < 6; i++) { f.onAlarm.emit({ name: 'apartment:' + key, scheduledTime: Date.now(), persistAcrossSessions: false }); await flush() }
  expect(fetcher).toHaveBeenCalledTimes(4)
  expect(f.records[RECORD_PREFIX + key]).toMatchObject({ phase: 'uncertain', recovery: 'exhausted', submissions: 4, received: false })
  await worker.reconcileRecovery()
  expect(f.records[RECORD_PREFIX + key]).toMatchObject({ submissions: 4, recovery: 'exhausted' })
})
it('uses exactly one refresh/replay and reserves every creation POST', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(response({ code: 'token_expired' }, 401)).mockResolvedValueOnce(response({}, 200)).mockResolvedValueOnce(response())
  const reserve = vi.fn(async () => undefined)
  const result = await createTaskCreationClient('https://localhost:5173', fetcher).submitCreation(intent, reserve)
  expect(result).toEqual({ ok: true, value: task }); expect(reserve).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls[1][0].pathname).toBe('/auth/refresh')
  expect(fetcher.mock.calls.every(([, options]) => options.credentials === 'include' && options.redirect === 'error')).toBe(true)
})
it.each([200, 201])('does not accept an HTTP %i reference as creation confirmation', async status => {
  expect(await createTaskCreationClient('https://localhost:5173', vi.fn(async () => response(task, status))).submitCreation(intent, async () => {})).toEqual({ ok: false, error: { kind: 'invalid_response' } })
})
it('sets the 180-second attempt timeout independently of worker lifetime', async () => {
  vi.useFakeTimers()
  const fetcher = vi.fn((_url, options) => new Promise<Response>((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))))
  const result = createTaskCreationClient('https://localhost:5173', fetcher).submitCreation(intent, async () => {})
  await vi.advanceTimersByTimeAsync(179999); expect(fetcher).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1)
  expect(await result).toEqual({ ok: false, error: { kind: 'timeout' } })
})
it('rejects wrong origins, frames, opaque origins and missing document metadata', () => {
  const f = fixture(); const port = f.port().value
  for (const patch of [{ origin: 'null' }, { frameId: 1 }, { documentId: undefined }, { url: 'https://localhost:5174/apartment_search' }, { id: 'foreign-extension' }]) {
    expect(() => validateSender({ ...port.sender, ...patch }, ['https://localhost:5173'], port)).toThrow()
  }
})

it('retains the accepted snapshot and rejects changed input or cross-tab transfer', async () => {
  const f = fixture(); const fetcher = vi.fn(async () => response())
  const worker = startExtension(f.api, ['https://localhost:5173'], 'https://localhost:5173', fetcher); await worker.ready
  const first = f.port()
  first.send({ protocol_version: 1, kind: 'initiate', intent }); await flush()
  first.send({ protocol_version: 1, kind: 'initiate', intent: { ...intent, input: { ...intent.input, requirements: 'Different' } } }); await flush()
  expect(first.value.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: { ok: false, error: { kind: 'rejected', code: 'idempotency_key_reused' } } }))
  const other = f.port(8)
  other.send({ protocol_version: 1, kind: 'recover', key, resume: false }); await flush()
  expect(other.value.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: { ok: false, error: { kind: 'rejected', code: 'requester_mismatch' } } }))
  expect(f.records[RECORD_PREFIX + key]).toMatchObject({ intent, reference: task })
  expect(fetcher).toHaveBeenCalledOnce()
})

it('withholds success on reference-write failure and recovers using the unchanged original key', async () => {
  const f = fixture(); let failReference = true
  const originalSet = f.session.set.getMockImplementation()!
  f.session.set.mockImplementation(async values => {
    if (failReference && Object.values(values).some(value => (value as { phase: string }).phase === 'confirmed')) throw new Error('quota')
    return originalSet(values)
  })
  const fetcher = vi.fn<typeof fetch>(async () => response())
  const worker = startExtension(f.api, ['https://localhost:5173'], 'https://localhost:5173', fetcher); await worker.ready
  const p = f.port(); p.send({ protocol_version: 1, kind: 'initiate', intent }); await flush()
  expect(p.value.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ outcome: { ok: true, value: task } }))
  expect(f.records[RECORD_PREFIX + key]).toMatchObject({ phase: 'submitting', reference: null })
  failReference = false
  f.onAlarm.emit({ name: 'apartment:' + key, scheduledTime: Date.now(), persistAcrossSessions: false }); await flush()
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls.map(([, options]) => JSON.parse(options!.body as string))).toEqual([intent, intent])
  expect(f.records[RECORD_PREFIX + key]).toMatchObject({ intent, reference: task })
})

it('suspends on authentication loss and only explicit resume starts a new bounded cycle', async () => {
  const f = fixture(); const fetcher = vi.fn().mockResolvedValueOnce(response({ code: 'unauthenticated' }, 401)).mockResolvedValue(response())
  const worker = startExtension(f.api, ['https://localhost:5173'], 'https://localhost:5173', fetcher); await worker.ready
  const p = f.port(); p.send({ protocol_version: 1, kind: 'initiate', intent }); await flush()
  expect(f.records[RECORD_PREFIX + key]).toMatchObject({ recovery: 'suspended', submissions: 1 })
  p.send({ protocol_version: 1, kind: 'recover', key, resume: false }); await flush()
  expect(fetcher).toHaveBeenCalledOnce()
  p.send({ protocol_version: 1, kind: 'recover', key, resume: true }); await flush()
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(f.records[RECORD_PREFIX + key]).toMatchObject({ phase: 'confirmed', submissions: 1 })
})
