import type { ProbeResult } from './backgroundProbe'
import type { ListingCapture } from './listingProbe'
import { feedbackPanel } from './probeFeedbackPage'
import { pageCaptureHistory, pageCaptureFileStem } from './pageCapturePage'

const feedback = feedbackPanel(chrome)
const history = pageCaptureHistory()

const button = document.querySelector<HTMLButtonElement>('#run')!
const status = document.querySelector<HTMLParagraphElement>('#status')!
const screenshot = document.querySelector<HTMLImageElement>('#screenshot')!
const download = document.querySelector<HTMLAnchorElement>('#download')!
const search = document.querySelector<HTMLInputElement>('#search')!
const listingImages = document.querySelector<HTMLDivElement>('#listing-images')!
const diagnosticsDownload = document.querySelector<HTMLAnchorElement>('#diagnostics')!
const artifactUrls = new Set<string>()
function releaseArtifacts() { for (const url of artifactUrls) URL.revokeObjectURL(url); artifactUrls.clear() }
window.addEventListener('pagehide', releaseArtifacts)
function listingSummary({ screenshot, elements, domSnapshot, accessibilityTree, readableText, ...listing }: ListingCapture) {
  return { ...listing, artifacts: { screenshot: !!screenshot, annotatedElements: !!elements, domDocuments: domSnapshot?.documents.length ?? 0, accessibilityNodes: accessibilityTree?.nodes.length ?? 0, textCharacters: readableText?.length ?? 0 } }
}
function addJsonArtifact(section: HTMLElement, index: number, kind: 'dom' | 'accessibility' | 'text' | 'elements', data: unknown, listing: ListingCapture) {
  const label = kind === 'elements' ? 'screenshot element map' : kind === 'dom' ? 'DOM' : kind === 'text' ? 'page text' : 'accessibility'
  const payload = { listingUrl: listing.finalUrl || listing.url, sourceUrl: listing.url, captureStartedAt: listing.captureStartedAt, capturedAt: listing.capturedAt, documentStable: listing.documentStable, screenshotFile: `apartment-${index + 1}.png`, artifactErrors: listing.artifactErrors ?? {}, format: kind === 'elements' ? 'PageController.getBrowserState' : kind === 'dom' ? 'CDP.DOMSnapshot.captureSnapshot' : kind === 'text' ? 'document.body.innerText' : 'CDP.Accessibility.getFullAXTree', scope: kind === 'elements' ? listing.elements?.scope : kind === 'dom' ? 'DOM document snapshots' : kind === 'text' ? 'rendered main-document text; hidden/collapsed content and iframe documents excluded' : 'main-frame accessibility tree', data }
  const serialized = JSON.stringify(payload, null, 2)
  const url = URL.createObjectURL(new Blob([serialized], { type: 'application/json' }))
  artifactUrls.add(url)
  const save = document.createElement('a')
  save.href = url; save.download = `apartment-${index + 1}.${kind}.json`; save.textContent = `Save ${label} JSON`
  save.dataset.listingArtifact = kind; save.dataset.listingIndex = String(index + 1); save.style.marginLeft = '16px'
  const details = document.createElement('details')
  const summary = document.createElement('summary'); summary.textContent = `View ${label}`
  details.append(summary)
  details.addEventListener('toggle', () => {
    if (details.open && details.childElementCount === 1) { const pre = document.createElement('pre'); pre.textContent = kind === 'text' ? String(data) : serialized; details.append(pre) }
  })
  if (kind === 'text') {
    const textUrl = URL.createObjectURL(new Blob([String(data)], { type: 'text/plain;charset=utf-8' }))
    artifactUrls.add(textUrl)
    const plain = document.createElement('a')
    plain.href = textUrl; plain.download = `apartment-${index + 1}.txt`; plain.textContent = 'Save plain text'; plain.dataset.listingText = String(index + 1); plain.style.marginLeft = '16px'
    section.append(plain)
  }
  section.append(save, details)
}
const fixtureOrigin = new URLSearchParams(location.search).get('fixture')
if (fixtureOrigin) status.textContent = 'Local mechanics fixture selected; this does not test the live website.'

button.addEventListener('click', async () => {
  if (feedback.isBusy()) { status.textContent = 'Wait for the feedback operation to finish before starting another test.'; return }
  button.disabled = true
  await feedback.reset()
  history.reset()
  search.disabled = true
  screenshot.hidden = true
  download.hidden = true
  diagnosticsDownload.hidden = true
  listingImages.replaceChildren()
  releaseArtifacts()
  status.textContent = 'Running in a background tab. You can continue working.'
  try {
    const reply = await chrome.runtime.sendMessage({ kind: 'background-probe:run', search: search.checked, ...(fixtureOrigin ? { fixtureOrigin } : {}) }) as ProbeResult
    if (!reply || typeof reply.ok !== 'boolean') throw new Error('No response from test worker')
    const { screenshot: image, pageCaptures, ...details } = reply
    const captureSummaries = pageCaptures?.map(({ screenshot: _image, ...capture }) => ({ ...capture, screenshotFile: `${pageCaptureFileStem(capture)}.png` }))
    const reportText = JSON.stringify({ ...details, ...(reply.ok ? { listings: reply.listings?.map(listingSummary) } : {}), pageCaptures: captureSummaries }, null, 2)
    const reportUrl = URL.createObjectURL(new Blob([reportText], { type: 'application/json' }))
    artifactUrls.add(reportUrl); diagnosticsDownload.href = reportUrl; diagnosticsDownload.hidden = false
    history.show(pageCaptures)
    if (image) {
      screenshot.src = image
      screenshot.hidden = false
      download.href = image
      download.hidden = false
    }
    if (!reply.ok) {
      status.textContent = `Failed at ${reply.stage}: ${reply.error}`
      return
    }
    feedback.show(reply)
    for (const [index, listing] of (reply.listings ?? []).entries()) {
      const section = document.createElement('section')
      const heading = document.createElement('h2')
      heading.textContent = `${index + 1}. ${listing.title || listing.address}`
      const description = document.createElement('p')
      const rentEvidence = listing.advertisedRent === null ? 'Site NYC/under-$2,500 filter verified; exact rent unreadable.' : `Advertised starting rent $${listing.advertisedRent.toLocaleString()}/month.`
      description.textContent = `${listing.address} — ${rentEvidence} ${listing.status === 'failed' ? listing.error : 'Annotated screenshot, element map, DOM, accessibility and page text captured.'} ${listing.capturedAt ? `Capture completed: ${listing.capturedAt}.` : ''}`
      const link = document.createElement('a')
      link.href = listing.url; link.textContent = 'Open listing'; link.target = '_blank'; link.rel = 'noopener'
      section.append(heading, description, link)
      if (listing.screenshot) {
        const save = document.createElement('a')
        save.href = listing.screenshot; save.download = `apartment-${index + 1}.png`; save.textContent = 'Save annotated listing screenshot'; save.style.marginLeft = '16px'
        const image = document.createElement('img')
        image.src = listing.screenshot; image.alt = `Listing ${index + 1}: ${listing.title || listing.address}`; image.dataset.listingScreenshot = String(index + 1)
        section.append(save, image)
      }
      if (listing.elements) addJsonArtifact(section, index, 'elements', listing.elements, listing)
      if (listing.domSnapshot) addJsonArtifact(section, index, 'dom', listing.domSnapshot, listing)
      if (listing.accessibilityTree) addJsonArtifact(section, index, 'accessibility', listing.accessibilityTree, listing)
      if (listing.readableText !== undefined) addJsonArtifact(section, index, 'text', listing.readableText, listing)
      listingImages.append(section)
    }
    const captured = reply.listings?.filter(listing => listing.status === 'captured').length ?? 0
    const failedChecks = [!reply.after.atBottom && 'results did not remain at the bottom', reply.executionTabSelected && 'an execution tab became selected', reply.listings?.some(listing => listing.status === 'failed') && 'one or more listing capture sets failed'].filter(Boolean).join('; ')
    status.textContent = reply.verdict === 'passed'
      ? `${reply.search ? `NYC/rent query verified; captured screenshot, DOM, accessibility and text for ${captured} matching listings. ` : ''}Results captured at the bottom; execution tabs were not selected. Check whether your own work stayed uninterrupted.`
      : reply.verdict === 'inconclusive'
        ? `Captured ${captured} of 5 requested listing pages. There may be fewer verifiable NYC listings under $2,500, or scrolling was not proven. Inspect the selection report and screenshots.`
        : `Captured ${captured} listing pages. Failed checks: ${failedChecks}. Inspect the activation timeline and per-listing errors.`
  } catch (error) { status.textContent = error instanceof Error ? error.message : 'Test failed' }
  finally { button.disabled = false; search.disabled = false }
})
