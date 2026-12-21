import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { inputSchema } from '@/features/apartment-search/types/task'
import type { TargetSite } from '@/features/apartment-search/types/targetSite'
import { savePendingSearch } from '@/features/apartment-search/utils/handoffStorage'

/** Original brief + chosen website → pending command → search page → existing controller. */
export function useStartApartmentSearch(brief: string, site: TargetSite | null) {
  const navigate = useNavigate()
  const starting = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const input = inputSchema.safeParse({ version: 1, requirements: brief, target_sites: site ? [site] : [] })

  function start() {
    if (starting.current || !input.success) return
    starting.current = true
    try {
      savePendingSearch({ idempotency_key: crypto.randomUUID(), input: input.data })
      navigate('/apartment_search')
      window.scrollTo(0, 0)
    } catch {
      starting.current = false
      setError('Could not save your search. Allow browser storage and try again.')
    }
  }

  return { start, canStart: input.success, error }
}
