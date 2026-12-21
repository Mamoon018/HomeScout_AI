import { startSchema, type InitiationIntent } from '@/features/apartment-search/types/task'
import { SESSION_INTENT_KEY } from '@/features/apartment-search/types/extensionProtocol'

const KEY = 'homescout.apartment.pending.v1'

/** A pending command is separate from the existing controller's recovery record. */
export function savePendingSearch(intent: InitiationIntent): void {
  sessionStorage.setItem(KEY, JSON.stringify(startSchema.parse(intent)))
}

export function loadPendingSearch(): InitiationIntent | null {
  const raw = sessionStorage.getItem(KEY)
  return raw ? startSchema.parse(JSON.parse(raw)) : null
}

export function clearPendingSearch(): void {
  sessionStorage.removeItem(KEY)
}

/** Prefill the unchanged search form, including when the extension is unavailable. */
export function loadSearchInput() {
  try {
    const saved = sessionStorage.getItem(SESSION_INTENT_KEY)
    return (saved ? startSchema.parse(JSON.parse(saved)) : loadPendingSearch())?.input
  } catch { return undefined }
}
