/** ACK-gated collection. Refillable worker pool; artifacts commit before owned tabs close. */
import type { ExecutionStore } from './executionStore'
import { WORKFLOW_LIMITS, type ListingOutcome, type WorkflowState } from './queueDiscovery'
import { log } from './initiationLedger'
import { isTargetSiteUrl, listingIdentity } from '../../frontend/src/features/apartment-search/utils/targetSites'

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const captureTime = () => new Date().toISOString().replace(/(\.\d{3})Z$/, '$1000Z')
export function createListingCollection(api: typeof chrome, store: ExecutionStore, eligible: (taskId: string) => Promise<boolean>) {
  const reusableTabs = new Map<string, number>()
  async function allowed(taskId: string) {
    const state = await store.getWorkflow(taskId)
    return state?.phase === 'collecting' && !!state.queue_ack?.saved && state.queue_ack.kind === 'queue' && state.queue_ack.task_id === taskId && await eligible(taskId)
  }
  async function capture(taskId: string, url: string): Promise<ListingOutcome> {
    let tabId: number | undefined, attached = false, owned = false
    let captured: ListingOutcome | undefined, failure: unknown, closeFailed = false
    try {
      if (!await allowed(taskId)) throw new Error('TASK_STOPPED')
      tabId = reusableTabs.get(url)
      reusableTabs.delete(url)
      if (tabId !== undefined) { try { await api.tabs.get(tabId) } catch { tabId = undefined } }
      if (tabId === undefined) tabId = (await api.tabs.create({ url, active: false })).id
      if (tabId === undefined) throw new Error('LISTING_TAB_MISSING')
      log('listing_tab_acquired', taskId, { task_id: taskId, tab_id: tabId, listing_index: (await store.getWorkflow(taskId))?.entries.findIndex(entry => entry.url === url) })
      await store.updateWorkflow(taskId, state => ({ ...state, worker_tabs: state.worker_tabs.some(tab => tab.tab_id === tabId) ? state.worker_tabs : [...state.worker_tabs, { tab_id: tabId!, url }] }))
      owned = true
      if (!await allowed(taskId)) throw new Error('TASK_STOPPED')
      const target = { tabId }
      await api.debugger.attach(target, '1.3'); attached = true
      async function evaluate<T>(expression: string): Promise<T> {
        const result = await api.debugger.sendCommand(target, 'Runtime.evaluate', { expression, returnByValue: true, timeout: 5000 }) as { result?: { value?: T }; exceptionDetails?: unknown }
        if (result.exceptionDetails || result.result?.value === undefined) throw new Error('LISTING_CAPTURE_FAILED')
        return result.result.value
      }
      const deadline = Date.now() + WORKFLOW_LIMITS.listingTimeout
      let document: { url: string; timeOrigin: number; text: string; ready: boolean } | undefined
      let lastText = '', settled = 0
      while (Date.now() < deadline) {
        if (!await allowed(taskId)) throw new Error('TASK_STOPPED')
        document = await evaluate<{ url: string; timeOrigin: number; text: string; ready: boolean }>(`({ url:location.href,timeOrigin:performance.timeOrigin,text:document.body?.innerText.trim()||'',ready:document.readyState==='complete' && !document.querySelector('[aria-busy="true"]') })`)
        if (/access denied|verify you are human|captcha/i.test(document.text.slice(0, 1000))) throw new Error('LISTING_BLOCKED')
        settled = document.ready && document.text && document.text === lastText ? settled + 1 : 0
        lastText = document.text
        if (settled >= 2) break
        await sleep(350)
      }
      if (!document?.ready || settled < 2) throw new Error('LISTING_TIMEOUT')
      log('listing_document_ready', taskId, { task_id: taskId, tab_id: tabId, text_characters: document.text.length })
      const expected = listingIdentity(url)
      const actual = listingIdentity(document.url)
      if (!isTargetSiteUrl(document.url, `${new URL(url).origin}/`) || expected && actual && actual !== expected) throw new Error('LISTING_REDIRECTED')
      if (document.text.length > 200000) throw new Error('LISTING_TEXT_TOO_LARGE')
      const shot = await api.debugger.sendCommand(target, 'Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }) as { data?: string }
      const after = await evaluate<{ url: string; timeOrigin: number; text: string }>('({url:location.href,timeOrigin:performance.timeOrigin,text:document.body?.innerText.trim()||""})')
      if (document.url !== after.url || document.timeOrigin !== after.timeOrigin || document.text !== after.text) throw new Error('LISTING_CHANGED_DURING_CAPTURE')
      if (!shot.data || atob(shot.data).length > 8 * 1024 * 1024) throw new Error('LISTING_IMAGE_TOO_LARGE')
      if (!await allowed(taskId)) throw new Error('TASK_STOPPED')
      const outcome: ListingOutcome = { url, captured_at: captureTime(), status: 'success', text: document.text, screenshot: `data:image/png;base64,${shot.data}`, reason: null }
      // Quota/commit failures propagate; the tab must stay open until a terminal cleanup.
      await store.saveListing(taskId, outcome)
      log('listing_artifacts_committed', taskId, { task_id: taskId, tab_id: tabId, text_characters: document.text.length, image_bytes: Math.floor(shot.data.length * 3 / 4) })
      captured = outcome
    } catch (error) {
      failure = error
      log('listing_attempt_failed', taskId, { task_id: taskId, tab_id: tabId, reason: error instanceof Error ? error.message : 'LISTING_CAPTURE_FAILED' }, 'warn')
      if (!await allowed(taskId)) failure = new Error('TASK_STOPPED')
      else try {
          await store.saveListing(taskId, { url, captured_at: captureTime(), status: 'failure', text: null, screenshot: null,
            reason: (error instanceof Error ? error.message : 'LISTING_CAPTURE_FAILED').slice(0, 500) })
        } catch { failure = new Error('LOCAL_SAVE_FAILED') }
    } finally {
      if (attached && tabId !== undefined) { try { await api.debugger.detach({ tabId }) } catch { /* Still close a durably saved tab. */ } }
      if (tabId !== undefined) {
        const saved = (await store.getListings(taskId)).some(item => item.url === url)
        const state = await store.getWorkflow(taskId)
        if (saved || state?.phase === 'stopped' || !state || !owned) {
          try { await api.tabs.remove(tabId) } catch { closeFailed = true }
          log(closeFailed ? 'listing_tab_close_failed' : 'listing_tab_closed', taskId, { task_id: taskId, tab_id: tabId, outcome_saved: saved }, closeFailed ? 'error' : 'info')
          if (state && !closeFailed) await store.updateWorkflow(taskId, item => ({ ...item, worker_tabs: item.worker_tabs.filter(tab => tab.tab_id !== tabId) }))
        }
      }
    }
    if (closeFailed) throw new Error('LISTING_TAB_CLOSE_FAILED')
    if (failure) throw failure
    if (!captured) throw new Error('LISTING_CAPTURE_FAILED')
    return captured
  }
  return {
    async collect(state: WorkflowState) {
      if (!state.queue_ack?.saved || state.queue_ack.kind !== 'queue' || state.queue_ack.task_id !== state.task_id) throw new Error('QUEUE_ACK_REQUIRED')
      const outcomes = await store.getListings(state.task_id)
      const existing = new Set(outcomes.filter(item => item.status === 'success' || (state.listing_attempts[item.url] ?? 0) >= WORKFLOW_LIMITS.listingAttempts).map(item => item.url))
      // Service-worker recovery reuses owned in-flight tabs rather than opening a second pool.
      for (const tab of state.worker_tabs) {
        if (existing.has(tab.url)) {
          await api.tabs.remove(tab.tab_id)
          await store.updateWorkflow(state.task_id, item => ({ ...item, worker_tabs: item.worker_tabs.filter(saved => saved.tab_id !== tab.tab_id) }))
        } else reusableTabs.set(tab.url, tab.tab_id)
      }
      const pending = state.entries.filter(entry => !existing.has(entry.url)).sort((a, b) => Number(reusableTabs.has(b.url)) - Number(reusableTabs.has(a.url)))
      let cursor = 0, failure: unknown
      const workers = await Promise.allSettled(Array.from({ length: Math.min(WORKFLOW_LIMITS.listingTabs, pending.length) }, async () => {
        while (cursor < pending.length && !failure) {
          const entry = pending[cursor++]
          let reason = 'LISTING_CAPTURE_FAILED', saved = false
          const previousAttempts = (await store.getWorkflow(state.task_id))?.listing_attempts[entry.url] ?? 0
          for (let attempt = previousAttempts; attempt < WORKFLOW_LIMITS.listingAttempts; attempt++) {
            await store.updateWorkflow(state.task_id, item => ({ ...item, listing_attempts: { ...item.listing_attempts, [entry.url]: attempt + 1 } }))
            log('listing_attempt_started', state.task_id, { task_id: state.task_id, listing_index: state.entries.findIndex(item => item.url === entry.url), attempt: attempt + 1 })
            try { await capture(state.task_id, entry.url); saved = true; break }
            catch (error) {
              reason = error instanceof Error ? error.message : reason
              if (!await allowed(state.task_id) || ['LOCAL_SAVE_FAILED', 'LISTING_TAB_CLOSE_FAILED'].includes(reason)) { failure = new Error(reason); break }
            }
          }
          if (failure) break
          if (!saved) {
            try {
              await store.saveListing(state.task_id, { url: entry.url, captured_at: captureTime(), status: 'failure', text: null, screenshot: null, reason: reason.slice(0, 500) })
              const interruptedTab = reusableTabs.get(entry.url)
              if (interruptedTab !== undefined) {
                await api.tabs.remove(interruptedTab)
                reusableTabs.delete(entry.url)
                await store.updateWorkflow(state.task_id, item => ({ ...item, worker_tabs: item.worker_tabs.filter(tab => tab.tab_id !== interruptedTab) }))
              }
              log('listing_capture_exhausted', state.task_id, { task_id: state.task_id, reason }, 'warn')
            } catch (error) { failure = error }
          }
        }
      }))
      for (const worker of workers) if (worker.status === 'rejected') failure ??= worker.reason
      if (failure) throw failure
      const final = await store.getListings(state.task_id)
      if (final.length !== state.entries.length || final.some(item => !state.entries.some(entry => entry.url === item.url))) throw new Error('INCOMPLETE_COLLECTION')
      return final
    },
  }
}
