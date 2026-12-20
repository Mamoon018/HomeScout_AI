import { uiActionSchema, type UIAction } from '../../frontend/src/features/apartment-search/types/actionProtocol'
import { annotationContext } from './annotatedScreenshot'
import type { ExecutionStore } from './executionStore'
import { log } from './initiationLedger'
import { queueLinks, requireQueued } from './queueDiscovery'
import { isTargetSiteUrl } from '../../frontend/src/features/apartment-search/utils/targetSites'

export function createUIActionExecution(api: typeof chrome, store: ExecutionStore, eligible: (taskId: string, key: string) => Promise<boolean>) {
  const live = new Map<string, Promise<'executed' | 'failed' | 'uncertain'>>()
  function execute(raw: UIAction): Promise<'executed' | 'failed' | 'uncertain'> {
    const action = uiActionSchema.parse(raw)
    const key = `${action.task_id}:${action.ss_id}`
    const previous = live.get(key)
    if (previous) return previous
    const work = (async () => {
      const receipt = await store.getDelivery(action.task_id, action.ss_id)
      if (receipt?.execution === 'executed' || receipt?.execution === 'failed' || receipt?.execution === 'uncertain') {
        log('ui_action_receipt_reused', action.task_id, { task_id: action.task_id, ss_id: action.ss_id, execution: receipt.execution })
        return receipt.execution
      }
      if (receipt?.execution === 'executing') {
        await store.updateDelivery(action, { execution: 'uncertain', reason: 'EXECUTION_INTERRUPTED' })
        return 'uncertain' as const
      }
      const capture = await store.getCapture(action.task_id)
      const input = await store.getInput(action.task_id)
      let attached = false
      let stage = 'validate_capture'
      try {
        if (!input || !capture || capture.ss_id !== action.ss_id || capture.tab_id === undefined || !capture.capture_identity) throw new Error('CAPTURE_UNAVAILABLE')
        if (!await eligible(action.task_id, input.key)) throw new Error('TASK_UNAVAILABLE')
        log('ui_action_execution_started', input.key, { task_id: action.task_id, ss_id: action.ss_id, action: action.action, tab_id: capture.tab_id, element_id: action.element_id })
        const tab = await api.tabs.get(capture.tab_id)
        // Chrome may omit Tab.url without a broad tabs/host permission. The
        // captured isolated-world helper verifies the actual URL and document.
        if (!isTargetSiteUrl(capture.capture_identity.url, input.input.target_sites[0]) || capture.target_site !== input.input.target_sites[0] || (tab.url && tab.url !== capture.capture_identity.url)) throw new Error('STALE_CAPTURE')
        // A terminal decision is a receipt only. Collection integration is separate;
        // never launch the standalone probe or dispatch another browser effect here.
        if (['pause', 'stop_stuck'].includes(action.action)) {
          await store.updateDelivery(action, { execution: 'executed', action })
          log('ui_agent_control_decision', input.key, { task_id: action.task_id, ss_id: action.ss_id, action: action.action })
          return 'executed' as const
        }
        await store.updateDelivery(action, { execution: 'executing', action })
        stage = 'attach_debugger'
        await api.debugger.attach({ tabId: capture.tab_id }, '1.3'); attached = true
        await api.debugger.sendCommand({ tabId: capture.tab_id }, 'Emulation.setFocusEmulationEnabled', { enabled: true })
        stage = 'captured_context'
        const { evaluate } = await annotationContext(api, capture.tab_id, capture.capture_identity.executionContextId)
        // Validate the isolated document before any action can take effect. A reload
        // destroys its old execution context even when the URL is unchanged.
        stage = 'validate_document'
        const document = await evaluate<{ success: boolean }>(`(() => { const capture = ${JSON.stringify(capture.capture_identity)}; if (!globalThis.__homeScoutScreenshotTagger || location.href !== capture.url || performance.timeOrigin !== capture.timeOrigin) throw new Error('STALE_CAPTURE'); return { success: true }; })()`)
        if (!document?.success) throw new Error('STALE_CAPTURE')
        stage = 'validate_action'
        log('ui_action_document_validated', input.key, { task_id: action.task_id, ss_id: action.ss_id, tab_id: capture.tab_id })
        if (['filters_ready', 'queue_complete'].includes(action.action)) {
          await store.updateDelivery(action, { execution: 'executed', action })
          return 'executed' as const
        }
        if (action.action === 'queue_listings') {
          stage = 'resolve_listing_links'
          const links = await evaluate<import('./queueDiscovery').ListingLink[]>(`globalThis.__homeScoutScreenshotTagger.resolveListingLinks(${JSON.stringify({ ...capture.capture_identity, ids: action.listing_element_ids })})`)
          if (!Array.isArray(links) || links.length !== action.listing_element_ids!.length) throw new Error('STALE_LISTING_REFERENCE')
          const queued = await store.updateWorkflow(action.task_id, state => queueLinks(state, action, links, input.input.target_sites[0]))
          log('listing_queue_committed', input.key, { task_id: action.task_id, ss_id: action.ss_id, queued_count: queued.entries.length })
          await store.updateDelivery(action, { execution: 'executed', action })
          return 'executed' as const
        }
        const workflow = await store.getWorkflow(action.task_id)
        if (workflow?.phase === 'queue_discovery') {
          if (['type', 'select'].includes(action.action)) throw new Error('FILTER_CHANGE_DURING_DISCOVERY')
          requireQueued(workflow, capture.listing_links ?? [])
          if (action.action === 'click' && capture.listing_links?.some(link => link.element_id === action.element_id
            && workflow.entries.some(entry => entry.url === link.href))) throw new Error('LISTING_NAVIGATION_DURING_DISCOVERY')
        }
        if (action.action === 'navigate' && !isTargetSiteUrl(action.url!, input.input.target_sites[0])) throw new Error('UNSUPPORTED_NAVIGATION_TARGET')
        const payload = JSON.stringify({ ...capture.capture_identity, action })
        stage = 'apply_captured_action'
        const prepared = await evaluate<{ success: boolean; x?: number; y?: number }>(`(() => { if (!globalThis.__homeScoutScreenshotTagger) throw new Error('STALE_CAPTURE'); return globalThis.__homeScoutScreenshotTagger.applyCapturedAction(${payload}); })()`)
        if (!prepared?.success) throw new Error('ACTION_PREPARATION_FAILED')
        const target = { tabId: capture.tab_id }
        if (action.action === 'click') {
          if (!Number.isFinite(prepared.x) || !Number.isFinite(prepared.y)) throw new Error('ELEMENT_UNAVAILABLE')
          stage = 'dispatch_click'
          for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
            await api.debugger.sendCommand(target, 'Input.dispatchMouseEvent', { type, x: prepared.x, y: prepared.y,
              ...(type === 'mouseMoved' ? {} : { button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }) })
          }
        } else if (action.action === 'press') {
          stage = 'dispatch_key'
          const codes: Record<string, number> = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34, Space: 32, ' ': 32 }
          const key = action.key === 'Space' ? ' ' : action.key!
          const text = key === 'Enter' ? '\r' : Array.from(key).length === 1 ? key : undefined
          for (const type of ['keyDown', 'keyUp']) {
            await api.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type, key,
              ...(codes[action.key!] !== undefined ? { windowsVirtualKeyCode: codes[action.key!] } : {}),
              ...(type === 'keyDown' && text !== undefined ? { text, unmodifiedText: text } : {}) })
          }
        } else if (action.action === 'navigate') {
          stage = 'navigate'
          const result = await api.debugger.sendCommand(target, 'Page.navigate', { url: action.url }) as { errorText?: string; isDownload?: boolean }
          if (result?.errorText || result?.isDownload) throw new Error('NAVIGATION_FAILED')
        } else if (action.action === 'back') {
          stage = 'navigation_history'
          const history = await api.debugger.sendCommand(target, 'Page.getNavigationHistory') as { currentIndex: number; entries: { id: number }[] }
          const previous = history?.entries?.[history.currentIndex - 1]
          if (!previous) throw new Error('NO_HISTORY')
          stage = 'navigate_back'
          await api.debugger.sendCommand(target, 'Page.navigateToHistoryEntry', { entryId: previous.id })
        }
        await store.updateDelivery(action, { execution: 'executed', action })
        log('ui_action_executed', input.key, { task_id: action.task_id, ss_id: action.ss_id })
        return 'executed' as const
      } catch (error) {
        // Once browser dispatch may have occurred, do not claim failure proves no effect.
        const reported = error instanceof Error ? error.message.match(/\b(STALE_CAPTURE|STALE_LISTING_REFERENCE|VISIBLE_LISTINGS_NOT_QUEUED|QUEUE_LIMIT_REACHED|FILTER_CHANGE_DURING_DISCOVERY|LISTING_NAVIGATION_DURING_DISCOVERY|UNSUPPORTED_NAVIGATION_TARGET|ELEMENT_UNAVAILABLE|OPTION_UNAVAILABLE|NO_HISTORY|INPUT_FAILED|INPUT_NOT_RETAINED|VALUE_NOT_RETAINED|NAVIGATION_FAILED|ACTION_PREPARATION_FAILED|CAPTURE_UNAVAILABLE|TASK_UNAVAILABLE)\b/)?.[1] : undefined
        const reason = stage === 'validate_document' ? 'STALE_CAPTURE' : reported ?? 'EXECUTION_FAILED'
        const listingDetail = error instanceof Error ? error.message.match(/STALE_LISTING_REFERENCE:([A-Z_]+):(\d+)/) : null
        if (listingDetail) log('listing_reference_rejected', input?.key ?? 'unknown', { task_id: action.task_id,
          ss_id: action.ss_id, element_id: Number(listingDetail[2]), diagnosis: listingDetail[1] }, 'warn')
        const state = !attached || ['STALE_CAPTURE', 'STALE_LISTING_REFERENCE', 'VISIBLE_LISTINGS_NOT_QUEUED', 'QUEUE_LIMIT_REACHED', 'FILTER_CHANGE_DURING_DISCOVERY', 'LISTING_NAVIGATION_DURING_DISCOVERY', 'UNSUPPORTED_NAVIGATION_TARGET', 'ELEMENT_UNAVAILABLE', 'OPTION_UNAVAILABLE', 'NO_HISTORY', 'ACTION_PREPARATION_FAILED'].includes(reason) ? 'failed' : 'uncertain'
        await store.updateDelivery(action, { execution: state, action, reason })
        log('ui_action_execution_failed', input?.key ?? 'unknown', { task_id: action.task_id, ss_id: action.ss_id, state, reason, stage, error_class: error instanceof Error ? error.name : 'Unknown' }, 'error')
        return state
      } finally {
        if (attached && capture?.tab_id !== undefined) {
          try { await api.debugger.sendCommand({ tabId: capture.tab_id }, 'Emulation.setFocusEmulationEnabled', { enabled: false }) }
          catch { log('ui_action_focus_restore_failed', input?.key ?? 'unknown', { task_id: action.task_id }, 'warn') }
          try { await api.debugger.detach({ tabId: capture.tab_id }) }
          catch { log('ui_action_debugger_detach_failed', input?.key ?? 'unknown', { task_id: action.task_id }, 'warn') }
        }
      }
    })().finally(() => live.delete(key))
    live.set(key, work)
    return work
  }
  return { execute }
}
