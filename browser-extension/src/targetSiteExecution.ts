import { annotatedScreenshot } from './annotatedScreenshot'
import { captureForFrontend, compactMapFile, type ExecutionInput, type ExecutionStore } from './executionStore'
import { log } from './initiationLedger'
import type { CaptureRecord } from '../../frontend/src/features/apartment-search/types/extensionProtocol'
import { workflowInput, resultFilterSignature } from './queueDiscovery'
import { TARGET_SITES } from '../../frontend/src/features/apartment-search/types/targetSite'

export type TargetSiteReceived = { type: 'target_site_received'; task_id: string }
const recoveryAlarm = (id: string) => `target-site:${id}`
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// Re-evaluated every poll: controls may be replaced during hydration.
const readinessExpression = (allowStatic: boolean) => `(() => {
  const controls = Array.from(document.querySelectorAll('input:not([type=hidden]), textarea, button, a[href], [contenteditable=true], [role=searchbox]'))
    .filter(node => { const r = node.getBoundingClientRect(); const s = getComputedStyle(node); return !node.disabled && !node.readOnly && node.getAttribute('aria-disabled') !== 'true' && r.width > 0 && r.height > 0 && s.visibility === 'visible' && s.display !== 'none'; });
  if (location.href === 'about:blank' || document.readyState !== 'complete' || !document.body?.innerText.trim() || (!${allowStatic} && !controls.length)) return null;
  globalThis.__homeScoutReadiness ??= { ids: new WeakMap(), next: 0 };
  const state = globalThis.__homeScoutReadiness;
  const items = controls.slice(0, 100).map(node => { if (!state.ids.has(node)) state.ids.set(node, ++state.next); const r = node.getBoundingClientRect(); return [state.ids.get(node), Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; });
  return { url: location.href, timeOrigin: performance.timeOrigin, signature: JSON.stringify(items) };
})()`
export const captureReadinessExpression = readinessExpression(false)

export function createTargetSiteExecution(api: typeof chrome, store: ExecutionStore, deliver: (input: ExecutionInput, record: CaptureRecord) => void) {
  const live = new Map<string, Promise<void>>()
  async function run(taskId: string) {
    const input = await store.getInput(taskId)
    if (!input) { log('execution_input_missing', 'unknown', { task_id: taskId }, 'warn'); return }
    log('target_site_received', input.key, { task_id: taskId, target_site: input.input.target_sites[0] })
    let record = await store.getCapture(taskId)
    if (record?.status === 'completed' || record?.status === 'failed') {
      await api.alarms.clear(recoveryAlarm(taskId))
      log('capture_redelivered', input.key, { task_id: taskId, ss_id: record.ss_id, status: record.status, tab_id: record.tab_id })
      deliver(input, captureForFrontend(record)); return
    }
    const targetSite = TARGET_SITES.find(site => site === input.input.target_sites[0])
    if (!targetSite || input.input.target_sites.length !== 1) throw new Error('UNSUPPORTED_TARGET_SITE')
    record ??= { task_id: taskId, ss_id: crypto.randomUUID(), status: 'pending', target_site: targetSite, compact_element_map_file: '' }
    record.compact_element_map_file = `${record.ss_id}.elements.json`
    let attached = false
    let tabId = record.tab_id
    let failure: unknown
    let stage = 'persist_pending'
    const trace = (event: string, fields: Record<string, unknown> = {}, level: 'info' | 'warn' | 'error' = 'info') =>
      log(event, input.key, { task_id: taskId, ss_id: record!.ss_id, tab_id: tabId, stage, ...fields }, level)
    try {
      // Persist pending work before any browser action, with a browser-managed wake-up.
      await store.saveCapture(record)
      trace('capture_pending_stored', { store: 'captures' })
      await api.alarms.create(recoveryAlarm(taskId), { delayInMinutes: 1 })
      stage = 'open_target_site'
      if (tabId !== undefined) {
        try { await api.tabs.get(tabId) } catch { throw new Error('Execution tab was closed') }
        trace('execution_tab_reused')
      } else {
        const frontend = await api.tabs.get(input.frontend_tab_id)
        const tab = await api.tabs.create({ url: record.target_site, active: false, windowId: frontend.windowId })
        if (tab.id === undefined) throw new Error('Chrome returned no execution tab')
        tabId = tab.id
        trace('execution_tab_opened', { target_site: record.target_site, active: tab.active ?? false })
        record = { ...record, tab_id: tabId }
        await store.saveCapture(record)
      }
      const target = { tabId }
      stage = 'attach_debugger'
      await api.debugger.attach(target, '1.3'); attached = true
      trace('debugger_attached')
      await api.debugger.sendCommand(target, 'Emulation.setFocusEmulationEnabled', { enabled: true })
      trace('focus_emulation_enabled')
      record = { ...record, status: 'capturing' }
      await store.saveCapture(record)
      deliver(input, captureForFrontend(record))
      async function evaluate<T>(expression: string): Promise<T> {
        const response = await api.debugger.sendCommand(target, 'Runtime.evaluate', { expression, returnByValue: true, timeout: 5000 }) as { result?: { value?: T }; exceptionDetails?: unknown }
        if (response.exceptionDetails) throw new Error('Page evaluation failed')
        return response.result?.value as T
      }
      type Identity = { url: string; timeOrigin: number; signature: string }
      let identity: Identity | null = null
      let stableSince = Date.now()
      let readinessError = ''
      const deadline = Date.now() + 45000
      stage = 'wait_for_controls'
      // Subsequent turns must be able to observe static zero-results or error pages too.
      const readiness = readinessExpression(Boolean((await store.getWorkflow(taskId))?.last_action))
      trace('page_readiness_waiting', { timeout_ms: 45000, stability_ms: 1000 })
      for (;;) {
        let next: Identity | null = null
        try { next = await evaluate(readiness); readinessError = '' } catch (error) { readinessError = error instanceof Error ? error.message : String(error) }
        if (!next || JSON.stringify(next) !== JSON.stringify(identity)) stableSince = Date.now()
        identity = next
        if (identity && Date.now() - stableSince >= 1000) break
        if (Date.now() >= deadline) {
          const page = await evaluate<{ title: string; url: string; ready: string }>('({ title: document.title, url: location.href, ready: document.readyState })').catch(() => null)
          throw new Error(`Page controls did not become usable and stable within 45 seconds (${readinessError || page?.title || page?.ready || 'page unavailable'})`)
        }
        await pause(250)
      }
      trace('page_controls_ready')
      stage = 'annotated_capture'
      trace('annotated_capture_started')
      const capture = await annotatedScreenshot(api, tabId, { task_id: taskId, ss_id: record.ss_id })
      const after = await evaluate<{ url: string; timeOrigin: number }>('({ url: location.href, timeOrigin: performance.timeOrigin })')
      if (after.url !== identity.url || after.timeOrigin !== identity.timeOrigin || capture.elements.url !== after.url || capture.elements.timeOrigin !== after.timeOrigin) throw new Error('Page navigated during capture; screenshot/map pair discarded')
      const workflow = await store.getWorkflow(taskId)
      const filter_signature = resultFilterSignature(capture.elements.url)
      if (workflow?.phase === 'queue_discovery' && workflow.filter_signature && workflow.filter_signature !== filter_signature) throw new Error('Search filters changed during discovery; queue coverage is incomplete')
      trace('annotated_screenshot_captured')
      record = { ...record, status: 'completed', annotated_screenshot: capture.screenshot,
        workflow: workflowInput(await store.updateWorkflow(taskId, state => ({ ...state,
          visited_urls: state.visited_urls.includes(capture.elements.url) ? state.visited_urls : [...state.visited_urls, capture.elements.url] }))),
        listing_links: capture.elements.listing_links ?? [],
        page_loading: capture.elements.loading ?? false,
        filter_signature,
        capture_identity: { captureId: capture.elements.captureId, url: capture.elements.url, timeOrigin: capture.elements.timeOrigin, executionContextId: capture.executionContextId },
        compact_element_map: compactMapFile(capture.elements, record) }
      trace('compact_element_map_created', { file_name: record.compact_element_map_file, bytes: record.compact_element_map!.size })
    } catch (error) {
      failure = error
      trace('capture_failed', { error: error instanceof Error ? error.message : String(error) }, 'error')
    }
    finally {
      if (attached && tabId !== undefined) {
        try { await api.debugger.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: false }); trace('focus_emulation_restored') }
        catch (error) { failure ??= error; trace('focus_emulation_restore_failed', {}, 'error') }
        try { await api.debugger.detach({ tabId }); trace('debugger_detached') }
        catch (error) { failure ??= error; trace('debugger_detach_failed', {}, 'error') }
      }
    }
    if (failure) record = { ...record, status: 'failed', error: failure instanceof Error ? failure.message : String(failure), annotated_screenshot: undefined, compact_element_map: undefined }
    stage = 'persist_capture'
    try { await store.saveCapture(record) }
    catch (error) { trace('capture_storage_failed', { store: 'captures' }, 'error'); throw error }
    await api.alarms.clear(recoveryAlarm(taskId))
    // Read back committed data; never report success from an in-memory capture.
    const saved = await store.getCapture(taskId)
    if (!saved) throw new Error('Committed capture record could not be read back')
    trace('capture_record_stored', { status: saved.status, store: 'captures', file_name: saved.compact_element_map_file })
    deliver(input, captureForFrontend(saved))
  }
  function onMessage(event: TargetSiteReceived) {
    if (event.type !== 'target_site_received') return Promise.resolve()
    const existing = live.get(event.task_id)
    if (existing) return existing
    const work = run(event.task_id).finally(() => live.delete(event.task_id))
    live.set(event.task_id, work)
    return work
  }
  api.alarms.onAlarm.addListener(alarm => {
    if (alarm.name.startsWith('target-site:')) void onMessage({ type: 'target_site_received', task_id: alarm.name.slice(12) }).catch(console.error)
  })
  return {
    onMessage,
    async nextTurn(taskId: string) {
      const current = await store.getCapture(taskId)
      if (!current || current.tab_id === undefined) throw new Error('EXECUTION_TAB_MISSING')
      await store.saveCapture({ task_id: taskId, ss_id: crypto.randomUUID(), target_site: current.target_site,
        tab_id: current.tab_id, status: 'pending', compact_element_map_file: '' })
      await onMessage({ type: 'target_site_received', task_id: taskId })
    },
    async recover() {
      for (const input of await store.allInputs()) {
        const record = await store.getCapture(input.task_id)
        if (!record || record.status === 'pending' || record.status === 'capturing') await api.alarms.create(recoveryAlarm(input.task_id), { delayInMinutes: 1 })
      }
    },
  }
}
