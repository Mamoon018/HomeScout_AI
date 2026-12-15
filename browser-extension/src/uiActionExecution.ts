import { uiActionSchema, type UIAction } from '../../frontend/src/features/apartment-search/types/actionProtocol'
import { annotationContext } from './annotatedScreenshot'
import type { ExecutionStore } from './executionStore'
import { log } from './initiationLedger'

export function createUIActionExecution(api: typeof chrome, store: ExecutionStore, eligible: (taskId: string, key: string) => Promise<boolean>) {
  const live = new Map<string, Promise<'executed' | 'failed' | 'uncertain'>>()
  function execute(raw: UIAction): Promise<'executed' | 'failed' | 'uncertain'> {
    const action = uiActionSchema.parse(raw)
    const key = `${action.task_id}:${action.ss_id}`
    const previous = live.get(key)
    if (previous) return previous
    const work = (async () => {
      const receipt = await store.getDelivery(action.task_id, action.ss_id)
      if (receipt?.execution === 'executed' || receipt?.execution === 'failed' || receipt?.execution === 'uncertain') return receipt.execution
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
        const tab = await api.tabs.get(capture.tab_id)
        // Chrome may omit Tab.url without a broad tabs/host permission. The
        // captured isolated-world helper verifies the actual URL and document.
        if (!capture.capture_identity.url.startsWith('https://www.apartments.com/') || (tab.url && tab.url !== capture.capture_identity.url)) throw new Error('STALE_CAPTURE')
        await store.updateDelivery(action, { execution: 'executing', action })
        stage = 'attach_debugger'
        await api.debugger.attach({ tabId: capture.tab_id }, '1.3'); attached = true
        await api.debugger.sendCommand({ tabId: capture.tab_id }, 'Emulation.setFocusEmulationEnabled', { enabled: true })
        stage = 'captured_context'
        const { evaluate } = await annotationContext(api, capture.tab_id, capture.capture_identity.executionContextId)
        const payload = JSON.stringify({ ...capture.capture_identity, element_id: action.element_id, text: action.text })
        stage = 'apply_captured_action'
        await evaluate(`globalThis.__homeScoutScreenshotTagger.applyCapturedAction(${payload})`)
        await store.updateDelivery(action, { execution: 'executed', action })
        log('ui_action_executed', input.key, { task_id: action.task_id, ss_id: action.ss_id })
        return 'executed' as const
      } catch (error) {
        // Once browser dispatch may have occurred, do not claim failure proves no effect.
        const reported = error instanceof Error ? error.message.match(/\b(STALE_CAPTURE|ELEMENT_UNAVAILABLE|INPUT_FAILED|INPUT_NOT_RETAINED|CAPTURE_UNAVAILABLE|TASK_UNAVAILABLE)\b/)?.[1] : undefined
        const reason = reported ?? 'EXECUTION_FAILED'
        const state = !attached || reason === 'STALE_CAPTURE' || reason === 'ELEMENT_UNAVAILABLE' ? 'failed' : 'uncertain'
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
