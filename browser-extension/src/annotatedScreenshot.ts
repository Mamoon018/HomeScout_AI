import { captureLayoutDiagnostic, captureLayoutError } from './captureLayoutDiagnostics'

declare const __PROBE_TAGGER__: string
export const CAPTURE_ATTEMPTS = 3

export type ScreenshotElements = {
  captureId: string; timeOrigin: number;
  url: string; title: string; header: string; content: string; footer: string;
  viewport: { width: number; height: number; devicePixelRatio: number }; scope: string;
  element_ids?: number[];
  listing_links?: import('./queueDiscovery').ListingLink[]; loading?: boolean; page_text?: string;
  listing_link_diagnostics?: import('../../frontend/scripts/listingLinkDiagnostics').ListingLinkDiagnosis[];
}

/** Use the existing tab debugger, keeping the execution tab inactive. */
export async function annotationContext(api: typeof chrome, tabId: number, existingContextId?: number) {
  const target = { tabId }
  const tree = await api.debugger.sendCommand(target, 'Page.getFrameTree') as { frameTree?: { frame?: { id?: string } } }
  const frameId = tree.frameTree?.frame?.id
  if (!frameId) throw new Error('Cannot identify the screenshot main frame')
  const world = existingContextId === undefined
    ? await api.debugger.sendCommand(target, 'Page.createIsolatedWorld', { frameId, worldName: 'home-scout-screenshot' }) as { executionContextId?: number }
    : { executionContextId: existingContextId }
  if (typeof world.executionContextId !== 'number') throw new Error('Cannot create the screenshot annotation context')
  async function evaluate<T>(expression: string): Promise<T> {
    const response = await api.debugger.sendCommand(target, 'Runtime.evaluate', {
      expression, contextId: world.executionContextId, awaitPromise: true, returnByValue: true, timeout: 5000,
    }) as { result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text || 'Screenshot annotation failed')
    return response.result?.value as T
  }
  return { evaluate, executionContextId: world.executionContextId }
}

export async function annotatedScreenshot(api: typeof chrome, tabId: number, trace?: { task_id: string; ss_id: string }) {
  const { evaluate, executionContextId } = await annotationContext(api, tabId)
  const target = { tabId }
  await evaluate(`(async () => { if (globalThis.__homeScoutScreenshotTagger?.captureProtocolVersion !== 4) { await globalThis.__homeScoutScreenshotTagger?.clean(); ${__PROBE_TAGGER__}\n } })()`)
  for (let attempt = 1; attempt <= CAPTURE_ATTEMPTS; attempt++) {
    let failure: unknown
    let stage = 'index_and_settle'
    try {
      const elements = await evaluate<ScreenshotElements>('globalThis.__homeScoutScreenshotTagger.tag()')
      if (!elements || typeof elements.content !== 'string' || typeof elements.url !== 'string') throw new Error('Annotation returned no element map')
      const validate = () => evaluate<boolean>(`globalThis.__homeScoutScreenshotTagger.validateCapture(${JSON.stringify(elements.captureId)})`)
      stage = 'before_screenshot'
      if (await validate() !== true) throw new Error('Capture validation failed')
      stage = 'capture_screenshot'
      const capture = await api.debugger.sendCommand(target, 'Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }) as { data?: string }
      if (!capture.data) throw new Error('Chrome returned no annotated screenshot')
      stage = 'after_screenshot'
      if (await validate() !== true) throw new Error('Capture validation failed')
      return { screenshot: `data:image/png;base64,${capture.data}`, elements, executionContextId }
    } catch (error) {
      failure = error
      if (!(error instanceof Error) || !error.message.includes('CAPTURE_LAYOUT_UNSTABLE')) throw error
      const diagnostic = captureLayoutDiagnostic(error)
      console.warn(JSON.stringify({ event: 'apartment.extension.capture_layout_rejected', tab_id: tabId,
        ...trace, attempt, max_attempts: CAPTURE_ATTEMPTS, stage, ...diagnostic }))
      if (attempt === CAPTURE_ATTEMPTS) throw new Error(`${captureLayoutError(diagnostic.reason, diagnostic.element_id, diagnostic.detail).message}: layout did not settle after ${CAPTURE_ATTEMPTS} attempts; screenshot/map pair discarded`)
    } finally {
      try { await evaluate('globalThis.__homeScoutScreenshotTagger?.clean()') }
      catch (error) {
        // A cleanup failure must not leave overlapping annotations for a retry.
        if (!failure) throw new Error(`Annotation cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
        console.warn('Screenshot annotation cleanup also failed', error)
        throw failure
      }
    }
  }
  throw new Error('CAPTURE_LAYOUT_UNSTABLE')
}
