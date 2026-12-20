import { initialWorkflow, queueLinks, requireQueued, recordAssessment, finishDiscovery, resultFilterSignature } from '../../../../browser-extension/src/queueDiscovery'
import { uiActionSchema } from '../../features/apartment-search/types/actionProtocol'
import type { UIAction } from '../../features/apartment-search/types/actionProtocol'

const task_id = '22345678-1234-4234-8234-123456789012', ss_id = '32345678-1234-4234-8234-123456789012'
const url = 'https://www.apartments.com/fixture/abc1234/?unit=1'
const action = (change: Partial<UIAction>): UIAction => ({ type: 'action', task_id, ss_id, action: 'queue_listings', listing_element_ids: [12], ...change })

it('resolves only observed IDs, preserves URL identity and deduplicates replay', () => {
  const initial = { ...initialWorkflow(task_id), phase: 'queue_discovery' as const }
  const links = [{ element_id: 12, href: url }]
  const state = queueLinks(initial, action({}), links)
  expect(state.entries).toEqual([{ url, ss_id }])
  expect(state.queue_receipt).toEqual({ ss_id, saved: true })
  expect(queueLinks(state, action({}), links)).toEqual(state)
  expect(() => queueLinks(initial, action({ listing_element_ids: [99] }), links)).toThrow('STALE')
  expect(() => requireQueued(initial, links)).not.toThrow()
  expect(() => requireQueued(state, links)).not.toThrow()
})
it('keeps distinct query-string listings and refuses invalid sources', () => {
  const initial = { ...initialWorkflow(task_id), phase: 'queue_discovery' as const }
  const state = queueLinks(initial, action({ listing_element_ids: [12, 13] }), [{ element_id: 12, href: url }, { element_id: 13, href: url.replace('unit=1', 'unit=2') }])
  expect(state.entries).toHaveLength(2)
  expect(() => queueLinks(initial, action({}), [{ element_id: 12, href: 'https://evil.example/flat' }])).toThrow('INVALID_LISTING_URL')
})
it('counts fresh correlated assessments once; uncertainty is separate from failure', () => {
  const previous = action({ action: 'click', listing_element_ids: null, element_id: 12 })
  const state = { ...initialWorkflow(task_id), last_action: previous }
  const decision = action({ assessment: { previous_ss_id: ss_id, status: 'no_progress', reason: 'Checkbox remains empty' } })
  const failed = recordAssessment(state, decision)
  expect(failed.no_progress_count).toBe(1)
  expect(recordAssessment(failed, decision).no_progress_count).toBe(1)
  const nextId = '42345678-1234-4234-8234-123456789012'
  const uncertain = recordAssessment({ ...failed, last_action: { ...previous, ss_id: nextId } }, action({ assessment: { previous_ss_id: nextId, status: 'uncertain', reason: 'Loading' } }))
  expect(uncertain.no_progress_count).toBe(1)
  expect(uncertain.uncertain_count).toBe(1)
  const progressed = recordAssessment({ ...uncertain, assessed_ss_id: null }, action({ assessment: { previous_ss_id: nextId, status: 'progress', reason: 'Filter is checked' } }))
  expect(progressed.no_progress_count).toBe(0)
  expect(progressed.uncertain_count).toBe(0)
  expect(() => recordAssessment(state, action({}))).toThrow('ASSESSMENT_MISMATCH')
})
it('requires queue confirmation and honest completion evidence', () => {
  const state = queueLinks({ ...initialWorkflow(task_id), phase: 'queue_discovery' }, action({}), [{ element_id: 12, href: url }])
  const complete = action({ action: 'queue_complete', listing_element_ids: null, text: 'All results accounted for', evidence: 'total_reconciled', expected_total: 1 })
  expect(finishDiscovery(state, complete, []).phase).toBe('queue_save')
  expect(() => finishDiscovery(state, { ...complete, expected_total: 2 }, [])).toThrow('COVERAGE')
  expect(() => finishDiscovery({ ...state, queue_receipt: null }, complete, [])).toThrow('PENDING')
  expect(() => finishDiscovery(state, { ...complete, evidence: 'zero_results' }, [])).toThrow('ZERO')
})
it('rejects obsolete readiness, malformed controls and duplicate listing IDs', () => {
  expect(uiActionSchema.safeParse(action({ action: 'stop_stuck', text: 'Blocked', listing_element_ids: null })).success).toBe(true)
  expect(uiActionSchema.safeParse(action({ action: 'stop_stuck', text: 'Blocked' })).success).toBe(false)
  expect(uiActionSchema.safeParse(action({ listing_element_ids: [12, 12] })).success).toBe(false)
  expect(uiActionSchema.safeParse({ type: 'action', task_id, ss_id, action: 'collection_ready' }).success).toBe(false)
})
it('does not move after an unconfirmed preceding queue operation even if the current view has no links', () => {
  const state = { ...initialWorkflow(task_id), phase: 'queue_discovery' as const, last_action: action({}) }
  expect(() => requireQueued(state, [])).toThrow('QUEUE_SAVE_PENDING')
})

it('uses the preceding capture receipt and freezes the queue before collection', () => {
  const selected = action({})
  const links = [{ element_id: 12, href: url }]
  const saved = { ...queueLinks({ ...initialWorkflow(task_id), phase: 'queue_discovery' }, selected, links), last_action: selected }
  const stale = { ...saved, queue_receipt: { ss_id: crypto.randomUUID(), saved: true } }
  expect(() => requireQueued(stale, [])).toThrow('QUEUE_SAVE_PENDING')
  const complete = action({ action: 'queue_complete', listing_element_ids: null, text: 'All observed links saved', evidence: 'end_marker' })
  expect(() => finishDiscovery(stale, complete, [])).toThrow('QUEUE_SAVE_PENDING')
  const frozen = finishDiscovery(saved, complete, [])
  for (const phase of ['queue_save', 'collecting', 'data_save', 'data_saved'] as const) {
    expect(() => queueLinks({ ...frozen, phase }, selected, links)).toThrow('INVALID_PHASE')
  }
})

it('does not require navigation candidates to be saved as listings', () => {
  const selected = action({})
  const state = { ...queueLinks({ ...initialWorkflow(task_id), phase: 'queue_discovery' }, selected,
    [{ element_id: 12, href: url }]), last_action: selected }
  expect(() => requireQueued(state, [{ element_id: 12, href: url }, { element_id: 13, href: 'https://www.apartments.com/account' }])).not.toThrow()
  expect(() => requireQueued({ ...state, queue_receipt: null }, [])).toThrow('QUEUE_SAVE_PENDING')
})
it('ignores known pagination while preserving ZIP-code and rent-filter changes', () => {
  expect(resultFilterSignature('https://www.apartments.com/new-york-ny/2/?page=2')).toBe(resultFilterSignature('https://www.apartments.com/new-york-ny/'))
  expect(resultFilterSignature('https://www.apartments.com/10001/')).not.toBe(resultFilterSignature('https://www.apartments.com/10002/'))
  expect(resultFilterSignature('https://www.apartments.com/new-york-ny/under-2500/')).not.toBe(resultFilterSignature('https://www.apartments.com/new-york-ny/under-3000/'))
})

it('queues WG-Gesucht references while refusing links from a different selected site', () => {
  const state = { ...initialWorkflow(task_id), phase: 'queue_discovery' as const }
  const wg = 'https://www.wg-gesucht.de/'
  expect(queueLinks(state, action({}), [{ element_id: 12, href: `${wg}14393093.html` }], wg).entries).toEqual([{ url: `${wg}14393093.html`, ss_id }])
  expect(() => queueLinks(state, action({}), [{ element_id: 12, href: url }], wg)).toThrow('INVALID_LISTING_URL')
})

it('normalizes WG pagination without hiding city, category or rent changes', () => {
  const first = 'https://www.wg-gesucht.de/wg-zimmer-in-Berlin.8.0.1.0.html?rent_to=1000'
  const next = first.replace('.1.0.html', '.1.1.html') + '&page=1&pagination=1'
  expect(resultFilterSignature(first)).toBe(resultFilterSignature(next))
  expect(resultFilterSignature(first.replace('.8.0.1.', '.8.1.1.'))).not.toBe(resultFilterSignature(first))
  expect(resultFilterSignature(first.replace('1000', '1200'))).not.toBe(resultFilterSignature(first))
})
