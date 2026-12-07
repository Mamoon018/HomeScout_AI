import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ApartmentSearchPage } from '@/pages/ApartmentSearchPage'
import { apartmentInput, apartmentTaskBody as task } from '@/mocks/fixtures/apartmentTaskBodies'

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
  expect(screen.getByText(/extension connection are ready/)).toBeInTheDocument()
})
