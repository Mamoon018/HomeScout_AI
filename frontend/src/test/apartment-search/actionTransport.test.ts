import { Blob as NodeBlob } from 'node:buffer'
import { createActionTransport, packAction } from '../../../../browser-extension/src/actionTransport'
import { executionStoreFixture } from './executionStoreFixture'
import { actionDeliverySchema } from '../../features/apartment-search/types/actionProtocol'

const task_id = '22345678-1234-4234-8234-123456789012'
const ss_id = '32345678-1234-4234-8234-123456789012'
const key = '12345678-1234-4234-8234-123456789012'
const input = { task_id, key, origin: 'https://localhost:5173', frontend_tab_id: 7,
  input: { version: 1 as const, requirements: 'River view 日本', target_sites: ['https://www.apartments.com/'] } }
const capture = { task_id, ss_id, status: 'completed' as const, target_site: 'https://www.apartments.com/' as const,
  compact_element_map_file: 'map.json', annotated_screenshot: 'data:image/png;base64,iVBORw0KGgo=',
  compact_element_map: new NodeBlob([JSON.stringify({ task_id, ss_id })]) as unknown as Blob }
const action = { type: 'action' as const, task_id, ss_id, action: 'type' as const, element_id: 8, text: 'demo' }
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve() }

class Socket {
  onopen?: () => void
  onclose?: (event: { code: number }) => void
  onerror?: () => void
  onmessage?: (event: { data: string }) => void
  sent: (string | ArrayBuffer)[] = []
  send(value: string | ArrayBuffer) { this.sent.push(value) }
  close() {}
  open() { this.onopen?.() }
  receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }) }
  disconnect(code = 1006) { this.onclose?.({ code }) }
  ping() { this.receive({ type: 'ping', task_id, ping_id: key }) }
}

async function fixture() {
  const store = executionStoreFixture()
  await store.acceptInput(input); await store.saveCapture(capture)
  const api = { cookies: { get: vi.fn(async () => ({ value: 'private-token' })) }, storage: { session: { remove: vi.fn() } },
    alarms: { create: vi.fn(), clear: vi.fn(), onAlarm: { addListener: vi.fn() } } } as unknown as typeof chrome
  const sockets: Socket[] = []
  const execute = vi.fn(async () => 'executed' as const)
  const display = vi.fn()
  const client = { refreshSession: vi.fn(async () => true), reportWorking: vi.fn(async () => 'continue' as const) }
  const transport = createActionTransport(api, store, input.origin, client, execute, display, {
    socketFactory: () => { const socket = new Socket(); sockets.push(socket); return socket as unknown as WebSocket },
  })
  return { store, api, sockets, execute, display, client, transport }
}

beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

it.each([
  { action: 'click', element_id: 0 }, { action: 'select', element_id: 0, value: 'studio' },
  { action: 'press', element_id: 0, key: 'Enter' }, { action: 'scroll', direction: 'down', pixels: 500 },
  { action: 'navigate', url: 'https://www.apartments.com/new-york-ny/' }, { action: 'back' },
])('delivers nullable $action responses through transport and the frontend contract', async fields => {
  const f = await fixture(); const work = f.transport.deliver(task_id); await flush()
  const socket = f.sockets[0]; socket.open(); socket.ping(); await flush()
  socket.receive({ type: 'ack', task_id, ss_id }); await flush()
  const message = { type: 'action', task_id, ss_id, element_id: null, text: null, value: null, key: null, direction: null, pixels: null, url: null, ...fields }
  socket.receive(message); await work
  expect(f.execute).toHaveBeenCalledWith(message)
  expect(actionDeliverySchema.parse(f.display.mock.calls.at(-1)?.[1])).toMatchObject({ status: 'executed', action: message })
})

it('packs UTF-8 byte lengths and the original files without exposing tokens', async () => {
  const frame = await packAction(input, capture)
  const size = new DataView(frame).getUint32(0, false)
  const bytes = new Uint8Array(frame)
  const header = JSON.parse(new TextDecoder().decode(bytes.slice(4, 4 + size)))
  expect(header.requirements).toBe(input.input.requirements)
  expect(header.image_size).toBe(8)
  expect(frame.byteLength).toBe(4 + size + header.image_size + header.element_map_size)
  expect(JSON.parse(new TextDecoder().decode(bytes.slice(4 + size + 8)))).toEqual({ task_id, ss_id })
})

it('sends only after first pong, stops upload retries at ACK, and executes once', async () => {
  const f = await fixture(); const work = f.transport.deliver(task_id); await flush()
  const socket = f.sockets[0]; socket.open()
  expect(JSON.parse(socket.sent[0] as string)).toMatchObject({ type: 'auth', access_token: 'private-token' })
  expect(socket.sent.filter(value => typeof value !== 'string')).toHaveLength(0)
  socket.ping(); socket.ping(); await flush()
  expect(socket.sent.filter(value => typeof value !== 'string')).toHaveLength(1)
  socket.receive({ type: 'ack', task_id, ss_id }); await flush()
  expect((await f.store.getDelivery(task_id, ss_id))?.acknowledged).toBe(true)
  expect((await f.store.getCapture(task_id))?.compact_element_map).toBeUndefined()
  socket.receive(action); await work
  expect(f.execute).toHaveBeenCalledOnce()
  expect(f.display.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'executed', action })
  for (const [, delivery] of f.display.mock.calls) expect(actionDeliverySchema.safeParse(delivery).success).toBe(true)
  expect(f.store.deleteTask).not.toHaveBeenCalled()
})

it('waits 8 and 16 seconds and removes every task copy after three ACK timeouts', async () => {
  const f = await fixture(); const work = f.transport.deliver(task_id); await flush()
  f.sockets[0].open(); f.sockets[0].ping()
  await vi.advanceTimersByTimeAsync(30000)
  expect(f.sockets).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(7999); expect(f.sockets).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1); f.sockets[1].open(); f.sockets[1].ping()
  await vi.advanceTimersByTimeAsync(30000)
  await vi.advanceTimersByTimeAsync(15999); expect(f.sockets).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(1); f.sockets[2].open(); f.sockets[2].ping()
  await vi.advanceTimersByTimeAsync(30000); await work
  expect(f.sockets).toHaveLength(3)
  expect(await f.store.getInput(task_id)).toBeUndefined()
  expect(await f.store.getCapture(task_id)).toBeUndefined()
  expect(await f.store.getDelivery(task_id, ss_id)).toBeUndefined()
  expect(f.api.storage.session.remove).toHaveBeenCalledWith('initiation:' + key)
  expect(f.display.mock.calls.at(-1)?.[1]).toMatchObject({ terminal: true, reason: 'DELIVERY_EXHAUSTED' })
})

it('resumes acknowledged work after disconnect without resending either file', async () => {
  const f = await fixture(); const work = f.transport.deliver(task_id); await flush()
  f.sockets[0].open(); f.sockets[0].ping()
  f.sockets[0].receive({ type: 'ack', task_id, ss_id }); await flush()
  f.sockets[0].disconnect(); await flush()
  await vi.advanceTimersByTimeAsync(8000)
  const reconnected = f.sockets[1]; reconnected.open(); reconnected.ping(); await flush()
  expect(reconnected.sent.filter(value => typeof value !== 'string')).toHaveLength(0)
  expect(reconnected.sent.map(value => JSON.parse(value as string))).toContainEqual({ type: 'resume', task_id, ss_id })
  reconnected.receive(action); await work
  expect(f.execute).toHaveBeenCalledOnce()
})

it.each(['reject', 'error'])('does not resend terminal %s messages', async type => {
  const f = await fixture(); const work = f.transport.deliver(task_id); await flush()
  f.sockets[0].open(); f.sockets[0].ping()
  if (type === 'error') { f.sockets[0].receive({ type: 'ack', task_id, ss_id }); await flush() }
  f.sockets[0].receive({ type, task_id, ss_id, reason: type === 'reject' ? 'IDENTITY_CONFLICT' : 'TASK_FAILED', ...(type === 'error' ? { retryable: false } : {}) })
  await work
  expect(f.sockets).toHaveLength(1)
  expect(f.execute).not.toHaveBeenCalled()
  expect(f.store.deleteTask).toHaveBeenCalledWith(task_id)
})

it('preserves the exhausted budget across a worker restart', async () => {
  const f = await fixture(); await f.store.updateDelivery(capture, { attempts: 3 })
  await f.transport.deliver(task_id)
  expect(f.sockets).toHaveLength(0)
  expect(f.store.deleteTask).toHaveBeenCalledWith(task_id)
})

it('rejects mismatched screenshot responses before browser execution', async () => {
  const f = await fixture(); const work = f.transport.deliver(task_id); await flush()
  f.sockets[0].open(); f.sockets[0].ping()
  f.sockets[0].receive({ ...action, ss_id: key }); await work
  expect(f.execute).not.toHaveBeenCalled()
  expect(f.store.deleteTask).toHaveBeenCalledWith(task_id)
})

it('reports failed cleanup and resumes terminal deletion without another upload', async () => {
  const f = await fixture()
  await f.store.updateDelivery(capture, { terminalReason: 'TASK_FAILED' })
  vi.mocked(f.store.deleteTask).mockRejectedValueOnce(new Error('transaction aborted'))
  await f.transport.deliver(task_id)
  expect(f.sockets).toHaveLength(0)
  expect(f.display.mock.calls.at(-1)?.[1]).toMatchObject({ reason: 'LOCAL_CLEANUP_FAILED', terminal: true })
  expect((await f.store.getDelivery(task_id, ss_id))?.terminalReason).toBe('TASK_FAILED')
})
