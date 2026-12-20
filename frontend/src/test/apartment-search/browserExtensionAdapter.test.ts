/// <reference types="chrome" />
import { createBrowserExtensionAdapter } from '@/features/apartment-search/api/browserExtensionAdapter'

it('keeps confirmations after waiter timeout, and sends receipt only when asked', async () => {
  vi.useFakeTimers()
  let onMessage!: (raw: unknown) => void
  const postMessage = vi.fn()
  const port = { onMessage: { addListener: (fn: typeof onMessage) => { onMessage = fn } }, onDisconnect: { addListener: vi.fn() }, postMessage, disconnect: vi.fn() }
  const runtime = { connect: vi.fn(() => port) } as unknown as typeof chrome.runtime
  const adapter = createBrowserExtensionAdapter('a'.repeat(32), runtime)
  const listener = vi.fn(); adapter.subscribe!(listener)
  const intent = { idempotency_key: '12345678-1234-4234-8234-123456789012', input: { version: 1 as const, requirements: 'Tram', target_sites: ['Site'] } }
  const promise = adapter.initiate(intent)
  expect(postMessage).toHaveBeenLastCalledWith({ protocol_version: 1, kind: 'initiate', intent: { idempotency_key: intent.idempotency_key } })
  await vi.advanceTimersByTimeAsync(60000)
  expect(await promise).toEqual({ ok: false, error: { kind: 'timeout' } })
  const task = { task_id: '22345678-1234-4234-8234-123456789012', state: 'completed', stage: null, updated_at: '2026-12-08T12:00:00.123456Z' }
  onMessage({ protocol_version: 1, kind: 'confirmation', key: intent.idempotency_key, outcome: { ok: true, value: task } })
  expect(listener).toHaveBeenCalledOnce(); expect(postMessage).toHaveBeenCalledTimes(1)
  adapter.acknowledge!(intent.idempotency_key, task.task_id)
  expect(postMessage).toHaveBeenLastCalledWith({ protocol_version: 1, kind: 'received', key: intent.idempotency_key, task_id: task.task_id, confirmation: true, input: intent.input })
  adapter.disconnect!(); vi.useRealTimers()
})
it('returns unavailable without attempting direct HTTP when runtime is missing', async () => {
  const adapter = createBrowserExtensionAdapter('a'.repeat(32), undefined)
  expect(await adapter.initiate({ idempotency_key: crypto.randomUUID(), input: { version: 1, requirements: 'Tram', target_sites: ['Site'] } })).toEqual({ ok: false, error: { kind: 'extension_unavailable' } })
})
