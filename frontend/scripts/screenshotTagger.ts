import { PageController } from '@page-agent/page-controller'

// Original extension's capture helper. Runs in a debugger-created isolated world.
const controller = new PageController({ viewportExpansion: 0, highlightOpacity: 0.12, highlightLabelOpacity: 1 })
let capture: { captureId: string; url: string; timeOrigin: number; elements: Map<number, { node: HTMLElement; signature: string }> } | undefined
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
      elements: new Map([...indexed].map(([index, item]) => [index, { node: item.ref, signature: signature(item.ref) }])) }
    await painted()
    return { ...state, captureId, timeOrigin: performance.timeOrigin,
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
      scope: 'Visible interactive elements in the main document; IDs are capture-local PageController indexes, not HTML id attributes or CDP node IDs.' }
  },
  async applyCapturedAction(input: { captureId: string; url: string; timeOrigin: number; element_id: number; text: string }) {
    if (!capture || capture.captureId !== input.captureId || capture.url !== input.url || location.href !== input.url ||
      capture.timeOrigin !== input.timeOrigin || performance.timeOrigin !== input.timeOrigin) throw new Error('STALE_CAPTURE')
    const saved = capture.elements.get(input.element_id)
    const node = saved?.node
    if (!node?.isConnected || saved?.signature !== signature(node) || !(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node.isContentEditable) ||
      node.getAttribute('aria-disabled') === 'true' || ('disabled' in node && node.disabled) || ('readOnly' in node && node.readOnly) ||
      (node instanceof HTMLInputElement && !['text', 'search', 'email', 'url', 'tel', 'number', 'password'].includes(node.type))) throw new Error('ELEMENT_UNAVAILABLE')
    const result = await controller.inputText(input.element_id, input.text)
    if (!result.success) throw new Error('INPUT_FAILED')
    const value = 'value' in node ? String(node.value) : node.textContent
    if (value !== input.text) throw new Error('INPUT_NOT_RETAINED')
    return { success: true, message: 'Text entered into the captured element.' }
  },
  async clean() {
    await controller.cleanUpHighlights()
    const container = document.getElementById('playwright-highlight-container')
    if (container && !container.childElementCount) container.remove()
    await painted()
    return true
  },
} })
