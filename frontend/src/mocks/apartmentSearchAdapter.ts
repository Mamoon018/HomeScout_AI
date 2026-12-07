import { createTask } from '@/features/apartment-search/api/apartmentSearchApi'
import type { ExtensionInitiationAdapter, TaskInputSnapshot } from '@/features/apartment-search/types/task'

/** Production bundle gate marker, shared with the existing mock-code check. */
export const APARTMENT_MOCK_MARKER = 'HOMESCOUT_DEV_MOCK_BACKEND'
export const preparedApartmentInput: TaskInputSnapshot = {
  version: 1,
  requirements: 'A bright two-room apartment in Berlin, up to €1,300 warm rent. Close to public transport, with a balcony and space to work from home.',
  target_sites: ['Demo apartment site'],
}

/** Simulates only extension initiation; all lifecycle state lives behind FastAPI. */
export const apartmentSearchAdapter: ExtensionInitiationAdapter = {
  initiate(intent) {
    // Keep the marker in the adapter's reachable code so the production gate detects leaks.
    console.info(APARTMENT_MOCK_MARKER, { event: 'apartment.extension_initiation', idempotency_key: intent.idempotency_key })
    return createTask(intent)
  },
}
