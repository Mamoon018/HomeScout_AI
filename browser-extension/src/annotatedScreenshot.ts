import { captureLayoutDiagnostic, captureLayoutError } from './captureLayoutDiagnostics'
import { createCaptureActivityLogger, type CaptureActivityRunner } from './captureActivity'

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
export async function annotationContext(api: typeof chrome, tabId: number, existingContextId?: number,
  activity: CaptureActivityRunner = async (_name, operation) => operation()) {
  const target = { tabId }
  const tree = await activity('read_frame_tree', () => api.debugger.sendCommand(target, 'Page.getFrameTree')) as { frameTree?: { frame?: { id?: string } } }
  const frameId = tree.frameTree?.frame?.id
  if (!frameId) throw new Error('Cannot identify the screenshot main frame')
  const world = existingContextId === undefined
    ? await activity('create_execution_context', () => api.debugger.sendCommand(target, 'Page.createIsolatedWorld', { frameId, worldName: 'home-scout-screenshot' })) as { executionContextId?: number }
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
  const context = { ...trace, tab_id: tabId, source: 'worker' as const }
  const setup = createCaptureActivityLogger({ ...context, attempt: 0 })
  const { evaluate, executionContextId } = await setup('execution_context_setup', () => annotationContext(api, tabId, undefined, setup))
  const target = { tabId }
  await setup('initialize_helper', () => evaluate(`(async () => { globalThis.__homeScoutCaptureTrace = ${JSON.stringify({ ...context, source: 'page', attempt: 0 })}; if (globalThis.__homeScoutScreenshotTagger?.captureProtocolVersion !== 7) { await globalThis.__homeScoutScreenshotTagger?.clean(); ${__PROBE_TAGGER__}\n } })()`))
  for (let attempt = 1; attempt <= CAPTURE_ATTEMPTS; attempt++) {
    let failure: unknown
    let stage = 'index_and_settle'
    const activity = createCaptureActivityLogger({ ...context, attempt })
    try {
      const elements = await activity('index_settle_and_annotate', () => evaluate<ScreenshotElements>(`globalThis.__homeScoutCaptureTrace = ${JSON.stringify({ ...context, source: 'page', attempt })}; globalThis.__homeScoutScreenshotTagger.tag()`))
      if (!elements || typeof elements.content !== 'string' || typeof elements.url !== 'string') throw new Error('Annotation returned no element map')
      const validate = () => evaluate<boolean>(`globalThis.__homeScoutScreenshotTagger.validateCapture(${JSON.stringify(elements.captureId)})`)
      stage = 'before_screenshot'
      await activity('validate_before_screenshot', async () => { if (await validate() !== true) throw new Error('Capture validation failed') })
      stage = 'capture_screenshot'
      const capture = await activity('capture_screenshot', async () => {
        const result = await api.debugger.sendCommand(target, 'Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }) as { data?: string }
        if (!result.data) throw new Error('Chrome returned no annotated screenshot')
        return result
      })
      stage = 'after_screenshot'
      await activity('validate_after_screenshot', async () => { if (await validate() !== true) throw new Error('Capture validation failed') })
      return { screenshot: `data:image/png;base64,${capture.data}`, elements, executionContextId }
    } catch (error) {
      failure = error
      if (!(error instanceof Error) || !error.message.includes('CAPTURE_LAYOUT_UNSTABLE')) throw error
      const diagnostic = captureLayoutDiagnostic(error)
      console.warn(JSON.stringify({ event: 'apartment.extension.capture_layout_rejected', tab_id: tabId,
        ...trace, attempt, max_attempts: CAPTURE_ATTEMPTS, stage, ...diagnostic }))
      if (attempt === CAPTURE_ATTEMPTS) throw new Error(`${captureLayoutError(diagnostic.reason, diagnostic.element_id, diagnostic.detail).message}: layout did not settle after ${CAPTURE_ATTEMPTS} attempts; screenshot/map pair discarded`)
    } finally {
      try { await activity('cleanup', () => evaluate('globalThis.__homeScoutScreenshotTagger?.clean()')) }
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
