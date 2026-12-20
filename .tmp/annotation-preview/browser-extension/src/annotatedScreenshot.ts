declare const __PROBE_TAGGER__: string

export type ScreenshotElements = {
  captureId: string; timeOrigin: number;
  url: string; title: string; header: string; content: string; footer: string;
  viewport: { width: number; height: number; devicePixelRatio: number }; scope: string;
  listing_links?: import('./queueDiscovery').ListingLink[]; loading?: boolean; page_text?: string;
  element_states?: import('../../frontend/src/features/apartment-search/types/elementState').ElementState[];
  annotation_legend?: string;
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

export async function annotatedScreenshot(api: typeof chrome, tabId: number) {
  const { evaluate, executionContextId } = await annotationContext(api, tabId)
  const target = { tabId }
  let failure: unknown
  try {
    await evaluate(`if (!globalThis.__homeScoutScreenshotTagger) { ${__PROBE_TAGGER__}\n }`)
    const elements = await evaluate<ScreenshotElements>('globalThis.__homeScoutScreenshotTagger.tag()')
    if (!elements || typeof elements.content !== 'string' || typeof elements.url !== 'string') throw new Error('Annotation returned no element map')
    const capture = await api.debugger.sendCommand(target, 'Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false }) as { data?: string }
    if (!capture.data) throw new Error('Chrome returned no annotated screenshot')
    return { screenshot: `data:image/png;base64,${capture.data}`, elements, executionContextId }
  } catch (error) { failure = error; throw error }
  finally {
    try { await evaluate('globalThis.__homeScoutScreenshotTagger?.clean()') }
    catch (error) {
      if (!failure) throw new Error(`Annotation cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
      console.warn('Screenshot annotation cleanup also failed', error)
    }
  }
}
