import type { PageCapture } from './backgroundProbe'

export const pageCaptureFileStem = (capture: Pick<PageCapture, 'sequence' | 'phase'>) => `step-${String(capture.sequence).padStart(2, '0')}-${capture.phase}`

/** Review historical screenshot/map pairs without rendering their JSON. */
export function pageCaptureHistory() {
  const panel = document.querySelector<HTMLElement>('#page-captures')!
  const select = document.querySelector<HTMLSelectElement>('#page-capture-select')!
  const image = document.querySelector<HTMLImageElement>('#page-capture-image')!
  const screenshot = document.querySelector<HTMLAnchorElement>('#page-capture-screenshot')!
  const map = document.querySelector<HTMLAnchorElement>('#page-capture-map')!
  let captures: PageCapture[] = []
  let mapUrl: string | undefined
  const release = () => { if (mapUrl) URL.revokeObjectURL(mapUrl); mapUrl = undefined }
  const labels: Record<PageCapture['phase'], string> = {
    'homepage-ready': 'Homepage ready, before the first action',
    'query-entered': 'Query entered, before submitting search',
    'results-ready': 'Results ready, before selecting listings or scrolling',
    'results-bottom': 'Results after scrolling, before opening listings',
    'page-bottom': 'Page after scrolling',
  }
  function render() {
    release()
    const capture = captures[Number(select.value)]
    if (!capture) return
    const stem = pageCaptureFileStem(capture)
    image.src = capture.screenshot; image.alt = labels[capture.phase]
    screenshot.href = capture.screenshot; screenshot.download = `${stem}.png`
    map.href = '#'; map.download = `${stem}.elements.json`
  }
  map.addEventListener('click', event => {
    const capture = captures[Number(select.value)]
    if (!capture) { event.preventDefault(); return }
    if (!mapUrl) mapUrl = URL.createObjectURL(new Blob([JSON.stringify({
      phase: capture.phase, nextAction: capture.nextAction, pageUrl: capture.elements.url,
      captureStartedAt: capture.captureStartedAt, capturedAt: capture.capturedAt, documentStable: capture.documentStable,
      screenshotFile: `${pageCaptureFileStem(capture)}.png`, format: 'PageController.getBrowserState', scope: capture.elements.scope,
      data: capture.elements,
    }, null, 2)], { type: 'application/json' }))
    map.href = mapUrl
  })
  select.addEventListener('change', render)
  window.addEventListener('pagehide', release)
  return {
    reset() { captures = []; release(); select.replaceChildren(); image.removeAttribute('src'); panel.hidden = true },
    show(pages: PageCapture[] = []) {
      captures = pages
      panel.hidden = !captures.length
      select.replaceChildren(...captures.map((capture, index) => {
        const option = document.createElement('option'); option.value = String(index); option.textContent = `${capture.sequence}. ${labels[capture.phase]}`; return option
      }))
      render()
    },
  }
}
