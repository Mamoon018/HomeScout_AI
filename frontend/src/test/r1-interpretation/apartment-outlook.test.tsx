import { fireEvent, render, screen, within } from '@testing-library/react'

import { ApartmentOutlook } from '@/features/r1-interpretation/components/apartment-outlook'
import type { ApartmentRequirement } from '@/features/r1-interpretation/types/r1'

const requirements: ApartmentRequirement[] = [
  'Furnished', 'Large double bed', 'Lamps', 'Bright lights', 'Room tables',
  'Separate side tables', 'Window',
].map((description, index) => ({ id: 20 + index, description, source_quote: description.toLowerCase() }))

it('shows plain numbered requirements with bounded pages and continuous numbering', () => {
  render(<ApartmentOutlook requirements={requirements} />)
  const list = screen.getByRole('list', { name: 'Apartment requirements' })
  expect(within(list).getAllByRole('listitem')).toHaveLength(6)
  expect(list).toHaveAttribute('start', '1')
  expect(screen.getByText('Furnished')).toHaveAttribute('title', 'From your brief: “furnished”')
  expect(screen.getByRole('button', { name: 'Previous apartment requirements' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Next apartment requirements' }))
  expect(screen.getByRole('list', { name: 'Apartment requirements' })).toHaveAttribute('start', '7')
  expect(screen.getByText('7–7 of 7')).toBeInTheDocument()
  expect(screen.getByText('Window')).toBeInTheDocument()
  expect(screen.queryByText('Furnished')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Next apartment requirements' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Previous apartment requirements' }))
  expect(screen.getByText('Furnished')).toBeInTheDocument()
})

it('uses one user-selected website and separate canonical links', () => {
  const { rerender } = render(<ApartmentOutlook key="run-a" requirements={requirements} />)
  const apartments = screen.getByRole('radio', { name: 'Apartments.com' })
  const wg = screen.getByRole('radio', { name: 'WG-Gesucht' })
  expect(apartments).not.toBeChecked()
  expect(wg).not.toBeChecked()
  expect(screen.getByRole('group', { name: 'Where should we search?' })).toHaveAccessibleDescription('Select one of the websites below.')
  expect(screen.getByText('Your choice')).toBeInTheDocument()
  expect(screen.getByText('No website selected')).toBeInTheDocument()
  fireEvent.click(apartments)
  expect(apartments).toBeChecked()
  expect(screen.getByText('Selected')).toBeInTheDocument()
  expect(screen.getByText('Apartments.com selected')).toBeInTheDocument()
  fireEvent.click(wg)
  expect(wg).toBeChecked()
  expect(apartments).not.toBeChecked()
  expect(screen.getByText('WG-Gesucht selected')).toBeInTheDocument()
  const link = screen.getByRole('link', { name: 'Visit Apartments.com (opens in a new tab)' })
  expect(link).toHaveAttribute('href', 'https://www.apartments.com/')
  expect(link).toHaveAttribute('target', '_blank')
  link.addEventListener('click', (event) => event.preventDefault())
  fireEvent.click(link)
  expect(wg).toBeChecked()
  expect(screen.getByText('WG-Gesucht selected')).toBeInTheDocument()
  rerender(<ApartmentOutlook key="run-b" requirements={requirements} />)
  expect(screen.getByRole('radio', { name: 'WG-Gesucht' })).not.toBeChecked()
  expect(screen.getByText('Your choice')).toBeInTheDocument()
  expect(screen.getByText('No website selected')).toBeInTheDocument()
})

it('handles empty extraction and shows the five planned outputs without invented results', () => {
  render(<ApartmentOutlook requirements={[]} />)
  expect(screen.getByText('No apartment requirements stated in this brief.')).toBeInTheDocument()
  const outputs = screen.getByRole('list', { name: 'Planned apartment results' })
  expect(within(outputs).getAllByRole('listitem')).toHaveLength(5)
  expect(screen.getByText('A preview of the search plan. No listings or scores yet.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Next apartment requirements' })).toBeDisabled()
})
