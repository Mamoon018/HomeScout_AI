import { PageController } from '@page-agent/page-controller'
import type { UIAction } from '../src/features/apartment-search/types/actionProtocol'
import { observedLinkUrl } from '../src/features/apartment-search/utils/targetSites'
import { beginStableCapture, clearScreenshotAnnotations, painted } from './screenshotCaptureLayout'
import { diagnoseListingReference, probeListingLink, type ListingLinkProbe } from './listingLinkDiagnostics'
import { captureLayoutError } from '../../browser-extension/src/captureLayoutDiagnostics'
import { createCaptureActivityLogger, type CaptureActivityContext } from '../../browser-extension/src/captureActivity'

// Original extension's capture helper. Runs in a debugger-created isolated world.
const controller = new PageController({ viewportExpansion: 0, highlightOpacity: 0, highlightLabelOpacity: 1 })
let capture: { captureId: string; url: string; timeOrigin: number; inventory: Set<number>;
  elements: Map<number, { node: HTMLElement; signature: string; href: string | null; probe: ListingLinkProbe }> } | undefined
let layout: Awaited<ReturnType<typeof beginStableCapture>> | undefined
function listingHref(node: HTMLElement): string | null {
  const anchor = node instanceof HTMLAnchorElement ? node : node.closest('a[href]')
  if (!(anchor instanceof HTMLAnchorElement)) return null
  if (!anchor.getAttribute('href')?.trim()) return null
  try {
    return observedLinkUrl(anchor.href, `${location.origin}/`)
  } catch { return null }
}
const signature = (node: HTMLElement) => JSON.stringify([node.tagName, node.getAttribute('type'), node.getAttribute('name'), node.getAttribute('aria-label'), node.getAttribute('placeholder')])
const activityLogger = () => createCaptureActivityLogger({ ...(globalThis as { __homeScoutCaptureTrace?: CaptureActivityContext }).__homeScoutCaptureTrace, source: 'page' })

Object.assign(globalThis, { __homeScoutScreenshotTagger: {
  captureProtocolVersion: 7,
  async tag() {
    layout?.stop()
    capture = undefined
    layout = undefined
    layout = await beginStableCapture(controller, activityLogger())
    const { state, elements: indexed } = layout
    const captureId = crypto.randomUUID()
    // Keep references from this exact controller index. Never rebuild indexes to execute.
    capture = { captureId, url: location.href, timeOrigin: performance.timeOrigin, inventory: new Set(),
      elements: new Map([...indexed].map(([index, item]) => [index, { node: item.node, signature: signature(item.node),
        href: listingHref(item.node), probe: probeListingLink(item.node, `${location.origin}/`) }])) }
    const listing_links = [...capture.elements].filter(([, entry]) => {
      const rect = entry.node.getBoundingClientRect()
      return entry.href && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth
    }).map(([element_id, entry]) => ({ element_id, href: entry.href! }))
    capture.inventory = new Set(listing_links.map(link => link.element_id))
    // Preserve failure evidence in the capture; older maps omitted raw href attributes.
    const listing_link_diagnostics = [...capture.elements].filter(([, entry]) => !entry.href &&
      (entry.probe.relation !== 'none' || entry.probe.nested_links.length))
      .map(([id, entry]) => diagnoseListingReference(id, entry, signature(entry.node), listingHref(entry.node), `${location.origin}/`, false))
    return { ...state, captureId, timeOrigin: performance.timeOrigin, element_ids: [...capture.elements.keys()], listing_links, listing_link_diagnostics,
      // The dependency's simplified markup may contain the original value
      // attribute even after native editing changes the live value property.
      controls: [...capture.elements].map(([element_id, { node }]) => {
        const panel = node.closest('dialog,[role="dialog"],form,[id$="_dropdown_form"],.modal')
        return { element_id, tag: node.tagName.toLowerCase(), name: node.getAttribute('name'),
          type: node.getAttribute('type'), label: (node.getAttribute('aria-label') ||
            ('labels' in node ? Array.from((node as HTMLInputElement).labels ?? []).map(label => label.textContent).join(' ') : '') ||
            node.getAttribute('title') || node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200),
          value: 'value' in node && node.getAttribute('type') !== 'password' ? String(node.value).slice(0, 2000) : null,
          panel: panel?.id || panel?.getAttribute('aria-label') || null,
          placeholder: node.getAttribute('placeholder'), lang: node.lang || document.documentElement.lang }
      }),
      loading: document.readyState !== 'complete' || !!document.querySelector('[aria-busy="true"]'),
      page_text: document.body.innerText.slice(0, 12000),
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
      scope: 'Visible interactive elements in the main document; IDs are capture-local PageController indexes, not HTML id attributes or CDP node IDs. listing_links contains usable same-site link candidates, including navigation; the agent selects actual listing image/title links. Neutral dashed outlines and dark ID badges identify targets only; they do not indicate selection. Original page fills and borders remain visible.' }
  },
  validateCapture(captureId: string) {
    if (!capture || capture.captureId !== captureId || !layout) throw captureLayoutError('CAPTURE_CHANGED')
    return layout.validate()
  },
  resolveListingLinks(input: { captureId: string; url: string; timeOrigin: number; ids: number[] }) {
    if (!capture || capture.captureId !== input.captureId || location.href !== input.url || capture.url !== input.url || performance.timeOrigin !== input.timeOrigin) throw new Error('STALE_CAPTURE')
    return input.ids.map(element_id => {
      const saved = capture!.elements.get(element_id)
      const node = saved?.node
      const diagnosis = diagnoseListingReference(element_id, saved, node ? signature(node) : null,
        node ? listingHref(node) : null, `${location.origin}/`, capture!.inventory.has(element_id))
      if (diagnosis.code !== 'OK') throw new Error(`STALE_LISTING_REFERENCE:${diagnosis.code}:${element_id}`)
      return { element_id, href: saved!.href! }
    })
  },
  diagnoseListingLinks(input: { captureId: string; url: string; timeOrigin: number; ids: number[] }) {
    if (!capture || capture.captureId !== input.captureId || capture.url !== input.url || location.href !== input.url
      || performance.timeOrigin !== input.timeOrigin) throw new Error('STALE_CAPTURE')
    return input.ids.map(id => {
      const saved = capture!.elements.get(id)
      return diagnoseListingReference(id, saved, saved ? signature(saved.node) : null,
        saved ? listingHref(saved.node) : null, `${location.origin}/`, capture!.inventory.has(id))
    })
  },
  async applyCapturedAction(input: { captureId: string; url: string; timeOrigin: number; action: UIAction }) {
    const activity = createCaptureActivityLogger({ ...(globalThis as { __homeScoutCaptureTrace?: CaptureActivityContext }).__homeScoutCaptureTrace, source: 'page' }, 'action')
    return activity('prepare_captured_action', async () => {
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
        // Prepare only. The worker uses trusted browser input, so sites receive
        // native beforeinput/input and the normal change event when focus leaves.
        node.focus({ preventScroll: true })
        if (document.activeElement !== node) throw new Error('ELEMENT_UNAVAILABLE')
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
    })
  },
  async verifyCapturedInput(input: { captureId: string; element_id: number; text: string }) {
    await new Promise(resolve => setTimeout(resolve, 100))
    const node = capture?.elements.get(input.element_id)?.node
    if (!capture || capture.captureId !== input.captureId || !node?.isConnected) throw new Error('INPUT_NOT_RETAINED')
    const value = 'value' in node ? String(node.value) : node.textContent
    if (value !== input.text) throw new Error('INPUT_NOT_RETAINED')
    return { success: true }
  },
  async clean() {
    layout?.stop()
    layout = undefined
    const activity = activityLogger()
    await activity('remove_annotations', () => clearScreenshotAnnotations(controller))
    await activity('cleanup_paint', () => painted())
    return true
  },
} })
