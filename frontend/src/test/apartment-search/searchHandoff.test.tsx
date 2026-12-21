import { StrictMode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useApartmentSearch } from '@/features/apartment-search/hooks/useApartmentSearch'
import { clearPendingSearch, loadPendingSearch, savePendingSearch } from '@/features/apartment-search/utils/handoffStorage'
import { clearBrief, loadBrief, saveBrief } from '@/features/r1-interpretation/utils/briefStorage'
import { apartmentTaskBody as task } from '@/mocks/fixtures/apartmentTaskBodies'
import { TARGET_SITES } from '@/features/apartment-search/types/targetSite'
import { SESSION_INTENT_KEY } from '@/features/apartment-search/types/extensionProtocol'

const intent = { idempotency_key: '12345678-1234-4234-8234-123456789012', input: { version: 1 as const, requirements: 'A furnished apartment near a tram.', target_sites: [TARGET_SITES[1]] } }
const ok = { ok: true as const, value: task }
const api = { getTaskStatus: vi.fn().mockResolvedValue(ok), cancelTask: vi.fn().mockResolvedValue(ok) }
beforeEach(() => sessionStorage.clear())
afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks() })

it('starts the pending command once and recovers its exact key after remount', async () => {
  savePendingSearch(intent)
  const adapter = { initiate: vi.fn().mockResolvedValue(ok), recover: vi.fn().mockResolvedValue(ok) }
  const first = renderHook(() => useApartmentSearch({ adapter, api }))
  await waitFor(() => expect(first.result.current.state.task).toEqual(task))
  expect(adapter.initiate).toHaveBeenCalledExactlyOnceWith(intent)
  expect(loadPendingSearch()).toBeNull()
  first.unmount()
  const second = renderHook(() => useApartmentSearch({ adapter, api }))
  await waitFor(() => expect(second.result.current.state.task).toEqual(task))
  expect(adapter.recover).toHaveBeenCalledWith(intent, false)
  expect(adapter.initiate).toHaveBeenCalledTimes(1)
})

it('survives StrictMode replay without issuing a second initiation', async () => {
  savePendingSearch(intent)
  const adapter = { initiate: vi.fn().mockResolvedValue(ok), recover: vi.fn().mockResolvedValue(ok) }
  const { result } = renderHook(() => useApartmentSearch({ adapter, api }), { wrapper: StrictMode })
  await waitFor(() => expect(result.current.state.task).toEqual(task))
  expect(adapter.initiate).toHaveBeenCalledTimes(1)
  expect(adapter.recover).toHaveBeenCalledWith(intent, false)
})

it('recovers an existing attempt before accepting another start command', async () => {
  sessionStorage.setItem(SESSION_INTENT_KEY, JSON.stringify(intent))
  savePendingSearch({ ...intent, idempotency_key: crypto.randomUUID() })
  const adapter = { initiate: vi.fn(), recover: vi.fn().mockResolvedValue(ok) }
  const { result } = renderHook(() => useApartmentSearch({ adapter, api }))
  await waitFor(() => expect(result.current.state.task).toEqual(task))
  expect(adapter.initiate).not.toHaveBeenCalled()
  expect(adapter.recover).toHaveBeenCalledWith(intent, false)
  expect(loadPendingSearch()).toBeNull()
})

it('retains the original command and key when initiation needs retry', async () => {
  savePendingSearch(intent)
  const adapter = { initiate: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'network' } }), recover: vi.fn().mockResolvedValue(ok) }
  const { result } = renderHook(() => useApartmentSearch({ adapter, api }))
  await waitFor(() => expect(result.current.state.uncertainty).toBe('initiation'))
  await act(async () => result.current.retryInitiation())
  expect(adapter.recover).toHaveBeenCalledWith(intent, true)
  expect(adapter.initiate).toHaveBeenCalledTimes(1)
})

it('keeps the command unconsumed when the extension is not configured', () => {
  savePendingSearch(intent)
  const { result } = renderHook(() => useApartmentSearch({ api }))
  expect(loadPendingSearch()).toEqual(intent)
  expect(result.current.state.error?.code).toBe('extension_not_configured')
})

it('clears terminal recovery so a subsequent search can start', async () => {
  savePendingSearch(intent)
  const adapter = { initiate: vi.fn().mockResolvedValue(ok), recover: vi.fn().mockResolvedValue(ok) }
  const terminalApi = { ...api, cancelTask: vi.fn().mockResolvedValue({ ok: true, value: { ...task, state: 'cancelled', updated_at: '2026-12-21T12:00:00.000001Z' } }) }
  const first = renderHook(() => useApartmentSearch({ adapter, api: terminalApi }))
  await waitFor(() => expect(first.result.current.state.task).toEqual(task))
  await act(async () => first.result.current.cancel())
  expect(sessionStorage.getItem(SESSION_INTENT_KEY)).toBeNull()
  first.unmount()
  const next = { ...intent, idempotency_key: crypto.randomUUID() }
  savePendingSearch(next)
  renderHook(() => useApartmentSearch({ adapter, api }))
  await waitFor(() => expect(adapter.initiate).toHaveBeenLastCalledWith(next))
})

it('scopes restored input to its run and clears brief, website and pending command', () => {
  saveBrief({ runId: 'run-a', brief: intent.input.requirements, site: TARGET_SITES[1] })
  savePendingSearch(intent)
  expect(loadBrief('run-a')?.site).toBe(TARGET_SITES[1])
  expect(loadBrief('run-b')).toBeNull()
  clearBrief()
  clearPendingSearch()
  expect(loadBrief('run-a')).toBeNull()
  expect(loadPendingSearch()).toBeNull()
})
