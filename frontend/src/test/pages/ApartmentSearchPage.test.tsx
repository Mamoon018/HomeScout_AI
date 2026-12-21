import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ApartmentSearchPage } from '@/pages/ApartmentSearchPage'
import { apartmentInput, apartmentTaskBody as task } from '@/mocks/fixtures/apartmentTaskBodies'
import { savePendingSearch, clearPendingSearch } from '@/features/apartment-search/utils/handoffStorage'

afterEach(() => vi.unstubAllGlobals())

it('composes the existing theme, confirms cancellation, and never fetches results', async () => {
  const { task_id: ignored, ...status } = task
  void ignored
  const fetch = vi.fn().mockImplementation((path: string) => Promise.resolve(Response.json(path.endsWith('/cancel') ? { ...task, state: 'cancelled', updated_at: '2026-12-07T12:00:00.000002Z' } : status)))
  vi.stubGlobal('fetch', fetch)
  render(<MemoryRouter><ApartmentSearchPage input={apartmentInput} adapter={{ initiate: async () => ({ ok: true, value: task }) }} /></MemoryRouter>)
  expect(document.documentElement).toHaveClass('theme-olive')
  expect(screen.getByRole('button', { name: 'Cancel search' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Start Search' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel search' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Cancel search' }))
  await screen.findByRole('heading', { name: 'Search cancelled' })
  expect(screen.getByRole('button', { name: 'Start Search' })).toBeEnabled()
  expect(screen.getByText('Stopped')).toBeInTheDocument()
  expect(fetch.mock.calls.some(([path]) => path.endsWith('/results'))).toBe(false)
})

it('does not silently enable a mock adapter outside development composition', () => {
  render(<MemoryRouter><ApartmentSearchPage /></MemoryRouter>)
  expect(screen.getByRole('button', { name: 'Start Search' })).toBeDisabled()
  expect(screen.getByText(/extension connection is not configured/)).toBeInTheDocument()
})

it('shows a blocked handoff instead of idle progress when extension configuration is missing', () => {
  savePendingSearch({ idempotency_key: crypto.randomUUID(), input: { ...apartmentInput, target_sites: ['https://www.wg-gesucht.de/'] } })
  render(<MemoryRouter><ApartmentSearchPage /></MemoryRouter>)
  expect(screen.getByRole('heading', { name: 'Search start needs attention' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Ready when you are' })).toBeNull()
  expect(screen.getByLabelText('Your requirements')).toHaveValue(apartmentInput.requirements)
  expect(screen.getByText(/extension connection is not configured/)).toBeInTheDocument()
  clearPendingSearch()
})

it('enables search after typing and submits only the selected site', async () => {
  const initiate = vi.fn(async () => ({ ok: false as const, error: { kind: 'extension_unavailable' as const } }))
  render(<MemoryRouter><ApartmentSearchPage adapter={{ initiate }} /></MemoryRouter>)
  expect(screen.getByRole('button', { name: 'Start Search' })).toBeDisabled()
  expect(screen.getByText('Enter your apartment requirements to enable search.')).toBeInTheDocument()
  expect(screen.getByRole('radio', { name: 'Apartments.com' })).toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: 'WG-Gesucht' }))
  expect(screen.getByRole('radio', { name: 'Apartments.com' })).not.toBeChecked()
  fireEvent.change(screen.getByLabelText('Your requirements'), { target: { value: 'Shared apartment in Berlin under €1000' } })
  expect(screen.getByRole('button', { name: 'Start Search' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: 'Start Search' }))
  await waitFor(() => expect(initiate).toHaveBeenCalledOnce())
  expect(initiate.mock.calls[0]).toEqual([expect.objectContaining({ input: { version: 1, requirements: 'Shared apartment in Berlin under €1000', target_sites: ['https://www.wg-gesucht.de/'] } })])
  await screen.findByText(/extension could not be reached/)
})

it('preserves a prepared WG-Gesucht selection', () => {
  render(<MemoryRouter><ApartmentSearchPage input={{ ...apartmentInput, target_sites: ['https://www.wg-gesucht.de/'] }} /></MemoryRouter>)
  expect(screen.getByRole('radio', { name: 'WG-Gesucht' })).toBeChecked()
})
