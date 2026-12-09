import { createBrowserExtensionAdapter } from '@/features/apartment-search/api/browserExtensionAdapter'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MockBadge } from '@/components/mock-badge'
import { Toaster } from '@/components/ui/sonner'
import { isApartmentDemo, isMockMode, resetOnModeChange } from '@/lib/mockMode'
import type { ApartmentSearchPageProps } from '@/pages/ApartmentSearchPage'
import { AppRoutes } from '@/routes/AppRoutes'
import './index.css'

/**
 * Starts the app. In a dev build with mock mode on, the mock backend is installed first, so the
 * very first API call is already answered by it. The static `import.meta.env.DEV` check lets
 * Vite drop the `mocks/` chunk from production builds entirely.
 */
async function start() {
  const mockOn = isMockMode()
  resetOnModeChange(mockOn)

  let scenario: string | null = null
  let apartmentSearch: ApartmentSearchPageProps = {}
  if (import.meta.env.VITE_APARTMENT_EXTENSION_ID) {
    apartmentSearch.adapter = createBrowserExtensionAdapter(import.meta.env.VITE_APARTMENT_EXTENSION_ID)
    if (import.meta.env.DEV && import.meta.env.VITE_APARTMENT_EXTENSION_SAMPLE === 'true') {
      apartmentSearch.input = { version: 1, requirements: 'A two-room apartment in Leipzig near a tram stop, with a balcony, under 1,300 euros warm rent.', target_sites: ['Sample Housing Leipzig'] }
      apartmentSearch.sampleInput = true
    }
  }
  if (import.meta.env.DEV && isApartmentDemo()) {
    const { apartmentSearchAdapter, preparedApartmentInput } = await import('@/mocks/apartmentSearchAdapter')
    apartmentSearch = { adapter: apartmentSearchAdapter, input: preparedApartmentInput }
    scenario = 'Apartment search · development HTTP demo'
  }
  if (import.meta.env.DEV && mockOn) {
    const { startMockMode } = await import('@/mocks')
    scenario = startMockMode(window.location.search)
  }

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <AppRoutes apartmentSearch={apartmentSearch} />
      <Toaster />
      {scenario && <MockBadge scenario={scenario} />}
    </StrictMode>,
  )
}

void start()
