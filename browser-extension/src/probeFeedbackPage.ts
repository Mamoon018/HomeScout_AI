import type { ProbeResult } from './backgroundProbe'
import type { FeedbackObservation, FeedbackReply, FeedbackSession } from './probeFeedback'

export function feedbackPanel(api: typeof chrome) {
  const panel = document.querySelector<HTMLElement>('#feedback-panel')!
  const target = document.querySelector<HTMLSelectElement>('#feedback-target')!
  const status = document.querySelector<HTMLElement>('#feedback-status')!
  const input = document.querySelector<HTMLTextAreaElement>('#feedback-input')!
  const send = document.querySelector<HTMLButtonElement>('#feedback-send')!
  const refresh = document.querySelector<HTMLButtonElement>('#feedback-refresh')!
  const stop = document.querySelector<HTMLButtonElement>('#feedback-stop')!
  const image = document.querySelector<HTMLImageElement>('#feedback-screenshot')!
  const download = document.querySelector<HTMLAnchorElement>('#feedback-download')!
  const imageDownload = document.querySelector<HTMLAnchorElement>('#feedback-image-download')!
  const mapDownload = document.querySelector<HTMLAnchorElement>('#feedback-map-download')!
  const observations = new Map<number, Partial<FeedbackObservation>>()
  let session: FeedbackSession | undefined
  let busy = false
  let summary = ''
  let blobUrl: string | undefined
  let mapUrl: string | undefined
  let expiryCheck = false
  function controls() { send.disabled = refresh.disabled = stop.disabled = target.disabled = busy || !session; input.disabled = busy || !session }
  function render() {
    const observation = observations.get(Number(target.value))
    image.hidden = !observation?.screenshot
    if (observation?.screenshot) image.src = observation.screenshot
    imageDownload.hidden = !observation?.screenshot
    if (observation?.screenshot) imageDownload.href = observation.screenshot
    if (observation?.elements) {
      const stem = `feedback-${observation.elements.captureId}`
      imageDownload.download = `${stem}.png`; mapDownload.download = `${stem}.elements.json`
    }
    if (mapUrl) URL.revokeObjectURL(mapUrl)
    mapUrl = undefined; mapDownload.href = '#'; mapDownload.hidden = !observation?.elements
    if (blobUrl) URL.revokeObjectURL(blobUrl)
    blobUrl = undefined
    download.href = '#'; download.hidden = !observation
  }
  function clock() {
    if (session && !busy) {
      const seconds = Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000))
      status.textContent = `${summary} Waiting for feedback: ${seconds}s remaining.`
      if (!seconds && !expiryCheck) {
        expiryCheck = true
        void request('status').finally(() => { expiryCheck = false })
      }
    }
  }
  async function request(operation: 'action' | 'refresh' | 'stop' | 'status') {
    if (!session || busy) return
    busy = true; controls()
    const selected = session.targets.find(item => item.tabId === Number(target.value))
    if (operation !== 'status') status.textContent = operation === 'action' ? 'Executing feedback and capturing the next observation…' : 'Updating feedback session…'
    try {
      const reply = await api.runtime.sendMessage({ kind: 'background-probe:feedback', operation, sessionId: session.id, tabId: selected?.tabId, captureId: selected?.captureId, ...(operation === 'action' ? { feedback: input.value } : {}) }) as FeedbackReply
      if (!reply || typeof reply.ok !== 'boolean') throw new Error('No response from the feedback worker.')
      session = reply.session
      if (reply.observation && selected) { observations.set(selected.tabId, reply.observation); render() }
      summary = reply.ok ? operation === 'action' ? 'Action completed; use the updated IDs below.' : operation === 'refresh' ? 'Observation refreshed; use the updated IDs below.' : 'Ready.' : `Feedback error: ${reply.actionCompleted ? 'Action was already sent. ' : ''}${reply.error}`
      status.textContent = operation === 'stop' && reply.ok ? 'Feedback stopped. Run the test to start another session.' : summary
    } catch (error) { summary = `Feedback connection error: ${error instanceof Error ? error.message : String(error)}`; status.textContent = summary }
    finally { busy = false; controls(); clock() }
  }
  const timer = setInterval(clock, 1000)
  mapDownload.addEventListener('click', event => {
    const elements = observations.get(Number(target.value))?.elements
    if (!elements) { event.preventDefault(); return }
    if (!mapUrl) mapUrl = URL.createObjectURL(new Blob([JSON.stringify({ pageUrl: elements.url, screenshotFile: imageDownload.download, format: 'PageController.getBrowserState', scope: elements.scope, data: elements }, null, 2)], { type: 'application/json' }))
    mapDownload.href = mapUrl
  })
  download.addEventListener('click', event => {
    const observation = observations.get(Number(target.value))
    if (!observation) { event.preventDefault(); return }
    // Large DOM/accessibility output is serialized only when explicitly downloaded.
    if (!blobUrl) blobUrl = URL.createObjectURL(new Blob([JSON.stringify({ tabId: Number(target.value), ...observation })], { type: 'application/json' }))
    download.href = blobUrl
  })
  send.addEventListener('click', () => { void request('action') })
  refresh.addEventListener('click', () => { void request('refresh') })
  stop.addEventListener('click', () => { void request('stop') })
  target.addEventListener('change', render)
  window.addEventListener('pagehide', () => { clearInterval(timer); if (blobUrl) URL.revokeObjectURL(blobUrl); if (mapUrl) URL.revokeObjectURL(mapUrl); if (session) void api.runtime.sendMessage({ kind: 'background-probe:feedback', operation: 'stop', sessionId: session.id }) })
  return {
    isBusy() { return busy },
    async reset() { if (session && !busy) await request('stop'); session = undefined; panel.hidden = true; observations.clear(); controls() },
    show(result: ProbeResult) {
      if (!result.ok || !result.feedbackSession) return
      session = result.feedbackSession
      observations.set(result.tabId, { screenshot: result.screenshot, elements: result.elements })
      for (const listing of result.listings ?? []) if (listing.tabId !== undefined) observations.set(listing.tabId, { screenshot: listing.screenshot, elements: listing.elements, readableText: listing.readableText, domSnapshot: listing.domSnapshot, accessibilityTree: listing.accessibilityTree, capturedAt: listing.capturedAt, artifactErrors: listing.artifactErrors ?? {} })
      target.replaceChildren(...session.targets.map(item => { const option = document.createElement('option'); option.value = String(item.tabId); option.textContent = item.label; return option }))
      summary = 'Ready. Use IDs from the selected page below.'
      panel.hidden = false; render(); controls(); clock()
    },
  }
}
