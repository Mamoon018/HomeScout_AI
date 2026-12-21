import type { PageController } from '@page-agent/page-controller'
import { captureLayoutDiagnostic, captureLayoutError } from '../../browser-extension/src/captureLayoutDiagnostics'
import { ANNOTATION_CONTAINER_ID, renderScreenshotAnnotations, targetRects, validateScreenshotAnnotations, type AnnotationElements } from './screenshotAnnotations'
import { createCaptureActivityLogger, type CaptureActivityRunner } from '../../browser-extension/src/captureActivity'

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const indexedElements = (controller: PageController) => new Map(
  [...(controller as unknown as { selectorMap: Map<number, { ref: HTMLElement }> }).selectorMap]
    .map(([id, entry]) => [id, { node: entry.ref }] as const),
)

const CONTROL_SELECTOR = 'a[href],button,input:not([type="hidden"]),textarea,select,summary,[onclick],[tabindex],[contenteditable="true"],[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="tab"],[role="option"],[role="combobox"],[role="slider"]'
const SEMANTIC_ATTRIBUTES = ['id', 'type', 'name', 'role', 'href', 'title', 'aria-label', 'aria-disabled',
  'aria-expanded', 'aria-checked', 'aria-selected', 'aria-controls', 'aria-haspopup', 'placeholder',
  'contenteditable', 'disabled', 'readonly', 'data-state']

function layoutSnapshot(elements: AnnotationElements) {
  const targets = new Map([...elements].map(([id, { node }]) => {
    const rects = targetRects(node, id)
    const style = node.ownerDocument.defaultView!.getComputedStyle(node)
    const state = new Map<string, string | null>(SEMANTIC_ATTRIBUTES.map(name => [name, node.getAttribute(name)]))
    if ('value' in node) state.set('value', String(node.value))
    if ('checked' in node) state.set('checked', String(node.checked))
    // Container text includes ads, clocks and unrelated descendants. Watch labels
    // only on actual leaf controls, rather than the whole text of a scroll region.
    if (node.matches('a,button,label,[role="button"],[role="link"]') && !node.querySelector(CONTROL_SELECTOR)) {
      state.set('label', node.textContent?.replace(/\s+/g, ' ').trim().slice(0, 2000) ?? '')
    }
    const visible = rects.some(rect => rect.width > 0 && rect.height > 0)
      && style.display !== 'none' && style.visibility === 'visible' && Number(style.opacity) > 0
    return [id, { rects, state, visible }] as const
  }))
  return { url: location.href, timeOrigin: performance.timeOrigin,
    viewport: [innerWidth, innerHeight, devicePixelRatio], scroll: [scrollX, scrollY], targets }
}
type LayoutSnapshot = ReturnType<typeof layoutSnapshot>

function layoutDifference(before: LayoutSnapshot, after: LayoutSnapshot): Error | null {
  if (before.url !== after.url || before.timeOrigin !== after.timeOrigin) return captureLayoutError('DOCUMENT_CHANGED')
  if (before.viewport.some((value, index) => value !== after.viewport[index])
    || before.scroll.some((value, index) => Math.abs(value - after.scroll[index]) > 0.5)) return captureLayoutError('VIEWPORT_CHANGED')
  for (const [id, target] of before.targets) {
    const next = after.targets.get(id)
    if (!next) return captureLayoutError('TARGET_REPLACED', id)
    if (target.visible !== next.visible) return captureLayoutError('TARGET_VISIBILITY_CHANGED', id)
    if (target.rects.length !== next.rects.length) return captureLayoutError('TARGET_MOVED', id, 'rect_count')
    for (const [index, rect] of target.rects.entries()) {
      for (const key of ['x', 'y', 'width', 'height'] as const) {
        if (Math.abs(rect[key] - next.rects[index][key]) > 0.5) return captureLayoutError('TARGET_MOVED', id, key)
      }
    }
    for (const key of new Set([...target.state.keys(), ...next.state.keys()])) {
      if (target.state.get(key) !== next.state.get(key)) return captureLayoutError('TARGET_STATE_CHANGED', id, key)
    }
  }
  return null
}

/** Newly visible controls matter; decorative/image/analytics DOM churn does not. */
function activeControls() {
  return new Set([...document.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)].filter(node => {
    if (node.closest(`#${ANNOTATION_CONTAINER_ID}`) || node.closest('[inert]')
      || node.matches(':disabled,[aria-disabled="true"]')) return false
    if (node.matches('[tabindex]') && node.tabIndex < 0 && !node.matches(CONTROL_SELECTOR.replace('[tabindex],', ''))) return false
    const rect = node.getBoundingClientRect(), style = getComputedStyle(node)
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth
      || style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) === 0 || style.pointerEvents === 'none') return false
    const hit = document.elementFromPoint((Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2,
      (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2)
    return hit === node || !!hit && node.contains(hit)
  }))
}

export const painted = () => new Promise<void>(resolve => {
  // Timers are necessary because background tabs can suspend animation frames.
  const timer = setTimeout(resolve, 150)
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve() }))
})

export async function clearScreenshotAnnotations(controller: PageController) {
  await controller.cleanUpHighlights()
  document.getElementById(ANNOTATION_CONTAINER_ID)?.remove()
}

async function waitForStableTargets(elements: AnnotationElements, deadline: number) {
  let controls = activeControls()
  let previous = layoutSnapshot(elements), matches = 0, lastChange: Error | null = null
  for (;;) {
    await pause(100)
    const current = layoutSnapshot(elements)
    const nextControls = activeControls()
    const inventoryChanged = controls.size !== nextControls.size || [...nextControls].some(node => !controls.has(node))
    const change = layoutDifference(previous, current) ?? (inventoryChanged ? captureLayoutError('CONTROL_SET_CHANGED', undefined, 'active_inventory') : null)
    controls = nextControls
    matches = change ? 0 : matches + 1
    if (change) lastChange = change
    if (matches >= 2) return current // Three matching observations, not a fixed sleep.
    if (performance.now() >= deadline) {
      const cause = lastChange ? captureLayoutDiagnostic(lastChange) : undefined
      throw captureLayoutError('SETTLE_TIMEOUT', cause?.element_id, cause?.reason)
    }
    previous = current
  }
}

/** Keep watching through CDP capture, including movement that later returns to its start. */
function watchLayout(elements: AnnotationElements, baseline: LayoutSnapshot) {
  let failure: Error | null = null
  const controls = activeControls()
  const isAnnotation = (node: Node) => {
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
    return !!element?.closest(`#${ANNOTATION_CONTAINER_ID}`)
  }
  const check = (includeInventory = false) => {
    if (failure) return
    try {
      failure = layoutDifference(baseline, layoutSnapshot(elements))
      if (!failure && includeInventory && [...activeControls()].some(node => !controls.has(node))) {
        failure = captureLayoutError('CONTROL_ADDED')
      }
    } catch (error) { failure = error instanceof Error ? error : captureLayoutError('UNKNOWN') }
  }
  const mutations = (records: MutationRecord[]) => {
    const pageChanged = records.some(record => !isAnnotation(record.target)
      && !(record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].every(isAnnotation)))
    if (pageChanged) check(true)
  }
  const observer = new MutationObserver(mutations)
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true })
  const timer = setInterval(() => check(), 50)
  return {
    validate() {
      mutations(observer.takeRecords())
      check(true)
      if (failure) throw failure
      return true
    },
    stop() { clearInterval(timer); observer.disconnect() },
  }
}

export async function beginStableCapture(controller: PageController,
  activity: CaptureActivityRunner = createCaptureActivityLogger({ source: 'page' })) {
  await activity('clear_previous_annotations', () => clearScreenshotAnnotations(controller))
  await activity('index_elements', () => controller.getBrowserState())
  let initial = indexedElements(controller)
  const deadline = performance.now() + 1500
  for (;;) {
    await activity('clear_index_highlights', () => clearScreenshotAnnotations(controller))
    const baseline = await activity('wait_for_layout_stability', () => waitForStableTargets(initial, deadline))
    const guard = watchLayout(initial, baseline)
    try {
      // Refresh descriptions and indexes after settling, then preserve this exact map.
      const state = await activity('refresh_element_index', () => controller.getBrowserState())
      const elements = indexedElements(controller)
      if (elements.size !== initial.size || [...elements].some(([id, entry]) => initial.get(id)?.node !== entry.node)) {
        const oldNodes = new Set([...initial.values()].map(entry => entry.node))
        const newNodes = new Set([...elements.values()].map(entry => entry.node))
        console.info(JSON.stringify({ event: 'apartment.extension.capture_index_difference',
          ...(globalThis as { __homeScoutCaptureTrace?: object }).__homeScoutCaptureTrace,
          initial_count: initial.size, refreshed_count: elements.size,
          added_count: [...newNodes].filter(node => !oldNodes.has(node)).length,
          removed_count: [...oldNodes].filter(node => !newNodes.has(node)).length,
          remapped_count: [...elements].filter(([id, entry]) => oldNodes.has(entry.node) && initial.get(id)?.node !== entry.node).length }))
        if (performance.now() >= deadline) throw captureLayoutError('CONTROL_SET_CHANGED', undefined, 'index_never_converged')
        // Rebase and settle the refreshed inventory instead of spending a whole
        // screenshot retry on controls that arrived during the first settling wait.
        guard.stop()
        initial = elements
        continue
      }
      guard.validate()
      await activity('clear_refreshed_highlights', () => clearScreenshotAnnotations(controller))
      await activity('apply_annotations', () => renderScreenshotAnnotations(elements))
      await activity('paint_annotations', () => painted())
      const validate = () => { guard.validate(); validateScreenshotAnnotations(elements); return true }
      await activity('validate_annotated_layout', () => validate())
      return { state, elements, validate, stop: guard.stop }
    } catch (error) {
      guard.stop()
      await activity('cleanup_failed_layout', () => clearScreenshotAnnotations(controller))
      throw error
    }
  }
}
