import type { PageController } from '@page-agent/page-controller'
import { captureLayoutDiagnostic, captureLayoutError } from '../../browser-extension/src/captureLayoutDiagnostics'
import { ANNOTATION_CONTAINER_ID, renderScreenshotAnnotations, targetRects, validateScreenshotAnnotations, type AnnotationElements } from './screenshotAnnotations'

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

async function waitForStableTargets(elements: AnnotationElements) {
  const deadline = performance.now() + 1500
  let previous = layoutSnapshot(elements), matches = 0, lastChange: Error | null = null
  for (;;) {
    await pause(100)
    const current = layoutSnapshot(elements)
    const change = layoutDifference(previous, current)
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

export async function beginStableCapture(controller: PageController) {
  await clearScreenshotAnnotations(controller)
  await controller.getBrowserState()
  const initial = indexedElements(controller)
  await clearScreenshotAnnotations(controller)
  const baseline = await waitForStableTargets(initial)
  const guard = watchLayout(initial, baseline)
  try {
    // Refresh descriptions and indexes after settling, then preserve this exact map.
    const state = await controller.getBrowserState()
    const elements = indexedElements(controller)
    if (elements.size !== initial.size || [...elements].some(([id, entry]) => initial.get(id)?.node !== entry.node)) throw captureLayoutError('CONTROL_SET_CHANGED')
    guard.validate()
    await clearScreenshotAnnotations(controller)
    renderScreenshotAnnotations(elements)
    await painted()
    const validate = () => { guard.validate(); validateScreenshotAnnotations(elements); return true }
    validate()
    return { state, elements, validate, stop: guard.stop }
  } catch (error) {
    guard.stop()
    await clearScreenshotAnnotations(controller)
    throw error
  }
}
