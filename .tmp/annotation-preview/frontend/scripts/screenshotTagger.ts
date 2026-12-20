import { PageController } from '@page-agent/page-controller'
import type { UIAction } from '../src/features/apartment-search/types/actionProtocol'
import { observedDetailUrl } from '../src/features/apartment-search/utils/targetSites'
import { captureElementState, styleScreenshotAnnotations } from './screenshotAnnotations'

// Original extension's capture helper. Runs in a debugger-created isolated world.
const controller = new PageController({ viewportExpansion: 0, highlightOpacity: 0, highlightLabelOpacity: 1 })
let capture: { captureId: string; url: string; timeOrigin: number; elements: Map<number, { node: HTMLElement; signature: string; href: string | null }> } | undefined
function listingHref(node: HTMLElement): string | null {
  const anchor = node instanceof HTMLAnchorElement ? node : node.closest('a[href]')
  if (!(anchor instanceof HTMLAnchorElement)) return null
  try {
    return observedDetailUrl(anchor.href, `${location.origin}/`)
  } catch { return null }
}
const signature = (node: HTMLElement) => JSON.stringify([node.tagName, node.getAttribute('type'), node.getAttribute('name'), node.getAttribute('aria-label'), node.getAttribute('placeholder')])
const painted = () => new Promise<void>(resolve => {
  // Background tabs can suspend animation frames; CDP still forces a surface render.
  const timer = setTimeout(resolve, 150)
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve() }))
})

Object.assign(globalThis, { __homeScoutScreenshotTagger: {
  async tag() {
    const state = await controller.getBrowserState()
    const captureId = crypto.randomUUID()
    // Keep references from this exact controller index. Never rebuild indexes to execute.
    const indexed = (controller as unknown as { selectorMap: Map<number, { ref: HTMLElement }> }).selectorMap
    capture = { captureId, url: location.href, timeOrigin: performance.timeOrigin,
      elements: new Map([...indexed].map(([index, item]) => [index, { node: item.ref, signature: signature(item.ref), href: listingHref(item.ref) }])) }
    styleScreenshotAnnotations(capture.elements)
    await painted()
    const listing_links = [...capture.elements].filter(([, entry]) => {
      const rect = entry.node.getBoundingClientRect()
      return entry.href && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth
    }).map(([element_id, entry]) => ({ element_id, href: entry.href! }))
    const element_states = [...capture.elements].map(([id, entry]) => captureElementState(id, entry.node))
    return { ...state, captureId, timeOrigin: performance.timeOrigin, listing_links, element_states,
      annotation_legend: 'Neutral dashed outlines and dark numbered badges identify targets only. They never indicate selected, checked, disabled or progress state. Original page fills and borders are preserved.',
      loading: document.readyState !== 'complete' || !!document.querySelector('[aria-busy="true"]'),
      page_text: document.body.innerText.slice(0, 12000),
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
      scope: 'Visible interactive elements in the main document; IDs are capture-local PageController indexes, not HTML id attributes or CDP node IDs.' }
  },
  resolveListingLinks(input: { captureId: string; url: string; timeOrigin: number; ids: number[] }) {
    if (!capture || capture.captureId !== input.captureId || location.href !== input.url || capture.url !== input.url || performance.timeOrigin !== input.timeOrigin) throw new Error('STALE_CAPTURE')
    return input.ids.map(element_id => {
      const saved = capture!.elements.get(element_id)
      const node = saved?.node
      if (!saved || !node?.isConnected || node.ownerDocument !== document || saved.signature !== signature(node) || !saved.href || listingHref(node) !== saved.href) throw new Error('STALE_LISTING_REFERENCE')
      const rect = node.getBoundingClientRect()
      if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight || getComputedStyle(node).visibility !== 'visible') throw new Error('STALE_LISTING_REFERENCE')
      return { element_id, href: saved.href }
    })
  },
  async applyCapturedAction(input: { captureId: string; url: string; timeOrigin: number; action: UIAction }) {
    if (!capture || capture.captureId !== input.captureId || capture.url !== input.url || location.href !== input.url ||
      capture.timeOrigin !== input.timeOrigin || performance.timeOrigin !== input.timeOrigin) throw new Error('STALE_CAPTURE')
    const action = input.action
    // Navigation still validates the screenshot document, but needs no element target.
    if (action.action === 'navigate' || action.action === 'back') return { success: true }
    if (action.action === 'scroll' && action.element_id == null) {
      window.scrollBy({ top: action.direction === 'down' ? action.pixels! : -action.pixels!, behavior: 'instant' })
      return { success: true }
    }
    const saved = capture.elements.get(action.element_id!)
    const node = saved?.node
    if (!node?.isConnected || node.ownerDocument !== document || saved?.signature !== signature(node) ||
      node.matches(':disabled, [aria-disabled="true"], [inert]') || node.closest('[inert]') ||
      !node.getClientRects().length || getComputedStyle(node).visibility !== 'visible') throw new Error('ELEMENT_UNAVAILABLE')
    if (action.action === 'scroll') {
      node.scrollBy({ top: action.direction === 'down' ? action.pixels! : -action.pixels!, behavior: 'instant' })
      return { success: true }
    }
    node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    const rect = node.getBoundingClientRect()
    const x = Math.max(0, Math.min(innerWidth - 1, rect.x + rect.width / 2))
    const y = Math.max(0, Math.min(innerHeight - 1, rect.y + rect.height / 2))
    const hit = document.elementFromPoint(x, y)
    if (hit !== node && !node.contains(hit)) throw new Error('ELEMENT_UNAVAILABLE')
    if (action.action === 'type') {
      if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node.isContentEditable) ||
        ('readOnly' in node && node.readOnly) ||
        (node instanceof HTMLInputElement && !['text', 'search', 'email', 'url', 'tel', 'number', 'password'].includes(node.type))) throw new Error('ELEMENT_UNAVAILABLE')
      const result = await controller.inputText(action.element_id!, action.text!)
      if (!result.success) throw new Error('INPUT_FAILED')
      const value = 'value' in node ? String(node.value) : node.textContent
      if (value !== action.text) throw new Error('INPUT_NOT_RETAINED')
    } else if (action.action === 'select') {
      if (!(node instanceof HTMLSelectElement)) throw new Error('ELEMENT_UNAVAILABLE')
      const option = Array.from(node.options).find(option => option.value === action.value)
      if (!option || option.disabled || (option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled)) throw new Error('OPTION_UNAVAILABLE')
      node.value = option.value
      option.selected = true
      node.dispatchEvent(new Event('input', { bubbles: true }))
      node.dispatchEvent(new Event('change', { bubbles: true }))
      if (node.value !== action.value) throw new Error('VALUE_NOT_RETAINED')
    } else if (action.action === 'press') {
      node.focus({ preventScroll: true })
      if (document.activeElement !== node) throw new Error('ELEMENT_UNAVAILABLE')
    }
    // The worker dispatches native click/keyboard events to these prepared targets.
    return { success: true, x, y }
  },
  async clean() {
    await controller.cleanUpHighlights()
    const container = document.getElementById('playwright-highlight-container')
    if (container && !container.childElementCount) container.remove()
    await painted()
    return true
  },
} })
