import { PageController, getElementByIndex } from '@page-agent/page-controller'
import type { FeedbackAction } from '../../browser-extension/src/probeFeedback'
import { beginStableCapture, clearScreenshotAnnotations, painted } from './screenshotCaptureLayout'
import { captureLayoutError } from '../../browser-extension/src/captureLayoutDiagnostics'

// Runs only in the debugger-created isolated world, never in the worker.
const controller = new PageController({ viewportExpansion: 0, highlightOpacity: 0.12, highlightLabelOpacity: 1 })
let captureId = ''
let capturedUrl = ''
const indexedIds = new Set<number>()
let layout: Awaited<ReturnType<typeof beginStableCapture>> | undefined
Object.assign(globalThis, { __homeScoutScreenshotTagger: {
  captureProtocolVersion: 4,
  async tag() {
    layout?.stop()
    captureId = ''
    layout = undefined
    layout = await beginStableCapture(controller)
    const { state } = layout
    captureId = crypto.randomUUID()
    capturedUrl = location.href
    indexedIds.clear()
    for (const match of state.content.matchAll(/\[(\d+)\]</g)) indexedIds.add(Number(match[1]))
    return { ...state, captureId, timeOrigin: performance.timeOrigin, viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
      scope: 'Visible interactive elements in the main document; IDs are capture-local PageController indexes, not HTML id attributes or CDP node IDs.' }
  },
  validateCapture(expectedCaptureId: string) {
    if (!layout || !captureId || captureId !== expectedCaptureId) throw captureLayoutError('CAPTURE_CHANGED')
    return layout.validate()
  },
  prepare(action: FeedbackAction, expectedCaptureId: string) {
    if (!captureId || captureId !== expectedCaptureId || capturedUrl !== location.href) throw new Error('The screenshot is stale. Refresh the observation before acting.')
    if (action.action === 'scroll' && action.element_id === undefined) {
      window.scrollBy({ top: action.direction === 'down' ? action.pixels : -action.pixels, behavior: 'instant' })
      return { scrolled: true }
    }
    if (action.element_id === undefined || !indexedIds.has(action.element_id)) throw new Error('Element ID is not in this screenshot.')
    // Pinned page-controller 1.12.4 keeps the exact indexed DOM references in selectorMap.
    // This adapter checks connectivity before the library or CDP can use that reference.
    const map = (controller as unknown as { selectorMap: Parameters<typeof getElementByIndex>[0] }).selectorMap
    const element = getElementByIndex(map, action.element_id)
    if (!element.isConnected || element.ownerDocument !== document) throw new Error('The indexed element was replaced. Refresh the observation.')
    if (element.matches(':disabled, [aria-disabled="true"], [readonly], [inert]') || element.closest('[inert]')) throw new Error('Element is disabled, read-only or inert.')
    const style = getComputedStyle(element)
    if (!element.getClientRects().length || style.visibility !== 'visible') throw new Error('Element is no longer visible. Refresh the observation.')
    if (action.action === 'scroll') {
      element.scrollBy({ top: action.direction === 'down' ? action.pixels : -action.pixels, behavior: 'instant' })
      return { scrolled: true }
    }
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    const rect = element.getBoundingClientRect()
    const x = Math.max(0, Math.min(innerWidth - 1, rect.x + rect.width / 2))
    const y = Math.max(0, Math.min(innerHeight - 1, rect.y + rect.height / 2))
    const hit = document.elementFromPoint(x, y)
    if (hit !== element && !element.contains(hit)) throw new Error('Another element covers this target.')
    if (action.action === 'type') {
      if (!(element instanceof HTMLInputElement && ['text', 'search', 'email', 'url', 'tel', 'password'].includes(element.type)) && !(element instanceof HTMLTextAreaElement) && !element.isContentEditable) throw new Error('Type requires an editable text input, textarea or contenteditable element.')
      element.focus({ preventScroll: true })
      if (document.activeElement !== element) throw new Error('Element could not retain focus.')
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) element.select()
      else { const range = document.createRange(); range.selectNodeContents(element); const selection = getSelection(); selection?.removeAllRanges(); selection?.addRange(range) }
    }
    if (action.action === 'press') { element.focus({ preventScroll: true }); if (document.activeElement !== element) throw new Error('Element could not retain focus.') }
    if (action.action === 'select') {
      if (!(element instanceof HTMLSelectElement)) throw new Error('Select requires a select element.')
      const option = Array.from(element.options).find(option => option.value === action.value || option.text === action.value)
      if (!option || option.disabled) throw new Error('No enabled matching option.')
      element.value = option.value
      element.dispatchEvent(new Event('input', { bubbles: true }))
      element.dispatchEvent(new Event('change', { bubbles: true }))
    }
    return { x, y }
  },
  async clean() {
    layout?.stop()
    layout = undefined
    await clearScreenshotAnnotations(controller)
    await painted()
    return true
  },
} })
