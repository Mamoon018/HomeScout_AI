/** Pure task-state transitions. Browser effects and IndexedDB commits stay with their owners. */
import type { UIAction } from '../../frontend/src/features/apartment-search/types/actionProtocol'
import { isTargetSiteUrl } from '../../frontend/src/features/apartment-search/utils/targetSites'

export const WORKFLOW_LIMITS = { queue: 1000, noProgress: 2, observations: 3, turns: 3000, saveBytes: 64 * 1024 * 1024, listingAttempts: 2, listingTimeout: 45000, listingTabs: 10 } as const
export type ListingLink = { element_id: number; href: string }
export type QueueEntry = { url: string; ss_id: string }
export type ListingOutcome = { url: string; captured_at: string; status: 'success' | 'failure'; text: string | null; screenshot: string | null; reason: string | null }
export type WorkflowState = {
  task_id: string; phase: 'filtering' | 'queue_discovery' | 'queue_save' | 'collecting' | 'data_save' | 'data_saved' | 'stopped';
  entries: QueueEntry[];
  queue_receipt: { ss_id: string; saved: boolean } | null;
  last_action: UIAction | null; last_action_result: 'executed' | 'failed' | 'uncertain' | null;
  no_progress_count: number; uncertain_count: number; assessed_ss_id: string | null;
  visited_urls: string[]; turns: number; queue_ack?: SaveAck; data_ack?: SaveAck;
  completion?: { evidence: 'end_marker' | 'zero_results' | 'total_reconciled'; expected_total: number | null; explanation: string };
  stopped_reason?: string; worker_tabs: { tab_id: number; url: string }[]; listing_attempts: Record<string, number>; filter_signature?: string;
}
export type SaveAck = { task_id: string; kind: 'queue' | 'data'; saved: true; successful: number; failed: number }
export function initialWorkflow(task_id: string): WorkflowState {
  return { task_id, phase: 'filtering', entries: [], queue_receipt: null,
    last_action: null, last_action_result: null, no_progress_count: 0, uncertain_count: 0, assessed_ss_id: null, visited_urls: [], turns: 0, worker_tabs: [], listing_attempts: {} }
}
export function resultFilterSignature(value: string) {
  const url = new URL(value)
  if (url.hostname === 'www.wg-gesucht.de') {
    // WG results encode city, category, offer type, then the pagination index.
    url.pathname = url.pathname.replace(/^(.*\.\d+\.\d+\.\d+)\.\d+\.html$/i, '$1.0.html')
    url.searchParams.delete('pagination')
  } else if (url.pathname.split('/').filter(Boolean).length > 1) url.pathname = url.pathname.replace(/\/[1-9]\d{0,2}\/?$/, '/')
  for (const name of ['page', 'pageNumber', 'pagenum']) url.searchParams.delete(name)
  url.searchParams.sort(); url.hash = ''
  return url.href
}
export function workflowInput(state: WorkflowState) {
  return { phase: state.phase,
    queued_urls: state.entries.map(e => e.url), last_action: state.last_action, last_action_result: state.last_action_result,
    queue_receipt: state.queue_receipt, no_progress_count: state.no_progress_count, uncertain_count: state.uncertain_count,
    recovery_limit: WORKFLOW_LIMITS.noProgress, observation_limit: WORKFLOW_LIMITS.observations, visited_urls: state.visited_urls }
}
export function observedListingUrl(value: string, targetSite?: string) {
  if (!isTargetSiteUrl(value, targetSite)) throw new Error('INVALID_LISTING_URL')
  const url = new URL(value)
  return url.href // Keep query and fragment; never collapse distinct listing identities.
}
export function recordAssessment(state: WorkflowState, action: UIAction): WorkflowState {
  const assessment = action.assessment
  if (!state.last_action) { if (assessment) throw new Error('UNEXPECTED_ASSESSMENT'); return state }
  if (!assessment || assessment.previous_ss_id !== state.last_action.ss_id) throw new Error('ASSESSMENT_MISMATCH')
  if (state.assessed_ss_id === assessment.previous_ss_id) return state
  return { ...state, assessed_ss_id: assessment.previous_ss_id,
    no_progress_count: assessment.status === 'progress' ? 0 : state.no_progress_count + Number(assessment.status === 'no_progress'),
    uncertain_count: assessment.status === 'progress' ? 0 : state.uncertain_count + Number(assessment.status === 'uncertain') }
}
export function queueLinks(state: WorkflowState, action: UIAction, links: ListingLink[], targetSite?: string): WorkflowState {
  if (state.phase !== 'queue_discovery') throw new Error('INVALID_PHASE')
  if (state.queue_receipt?.ss_id === action.ss_id && state.queue_receipt.saved) return state
  const selected = action.listing_element_ids!.map(id => {
    const link = links.find(item => item.element_id === id)
    if (!link) throw new Error('STALE_LISTING_REFERENCE')
    return { url: observedListingUrl(link.href, targetSite), ss_id: action.ss_id }
  })
  const entries = [...state.entries]
  for (const entry of selected) if (!entries.some(item => item.url === entry.url)) entries.push(entry)
  if (entries.length > WORKFLOW_LIMITS.queue) throw new Error('QUEUE_LIMIT_REACHED')
  return { ...state, entries, queue_receipt: { ss_id: action.ss_id, saved: true } }
}
export function requireQueued(state: WorkflowState, _links: ListingLink[]) {
  if (state.phase !== 'queue_discovery') return
  if (state.last_action?.action === 'queue_listings' && (!state.queue_receipt?.saved || state.queue_receipt.ss_id !== state.last_action.ss_id)) throw new Error('QUEUE_SAVE_PENDING')
  // The map exposes link candidates, including navigation. The agent selects the
  // listings; only its selected batch must be committed before movement.
}
export function finishDiscovery(state: WorkflowState, action: UIAction, links: ListingLink[]): WorkflowState {
  requireQueued(state, links)
  if (state.phase !== 'queue_discovery' || !action.evidence || !action.text) throw new Error('INVALID_COMPLETION')
  if (state.entries.length && !state.queue_receipt?.saved) throw new Error('QUEUE_SAVE_PENDING')
  if (action.evidence === 'zero_results' && state.entries.length) throw new Error('INVALID_ZERO_RESULTS')
  if (action.evidence === 'total_reconciled' && action.expected_total !== state.entries.length) throw new Error('COVERAGE_MISMATCH')
  return { ...state, phase: 'queue_save', completion: { evidence: action.evidence, expected_total: action.expected_total ?? null, explanation: action.text.slice(0, 500) } }
}
