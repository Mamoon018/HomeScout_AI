import { PageController } from '@page-agent/page-controller'

// Original extension's capture helper. Runs in a debugger-created isolated world.
const controller = new PageController({ viewportExpansion: 0, highlightOpacity: 0.12, highlightLabelOpacity: 1 })
const painted = () => new Promise<void>(resolve => {
  // Background tabs can suspend animation frames; CDP still forces a surface render.
  const timer = setTimeout(resolve, 150)
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve() }))
})

Object.assign(globalThis, { __homeScoutScreenshotTagger: {
  async tag() {
    const state = await controller.getBrowserState()
    const captureId = crypto.randomUUID()
    await painted()
    return { ...state, captureId, timeOrigin: performance.timeOrigin,
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
      scope: 'Visible interactive elements in the main document; IDs are capture-local PageController indexes, not HTML id attributes or CDP node IDs.' }
  },
  async clean() {
    await controller.cleanUpHighlights()
    const container = document.getElementById('playwright-highlight-container')
    if (container && !container.childElementCount) container.remove()
    await painted()
    return true
  },
} })
