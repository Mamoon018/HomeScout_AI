import { annotatedScreenshot, type ScreenshotElements } from './annotatedScreenshot'
/** Bounded, opt-in listing screenshots. Matches use the advertised starting rent. */
export type ListingCandidate = { url: string; title: string; address: string; advertisedRent: number | null; priceEvidence: 'card' | 'site-filter' }
export type ListingSelection = { scanned: number; matching: number; appliedFilterVerified: boolean; candidates: ListingCandidate[]; skipped: { title: string; reason: string; address?: string; pricingText?: string }[] }
export type ListingDomSnapshot = { documents: Record<string, unknown>[]; strings: string[] }
export type ListingAccessibilityTree = { nodes: Record<string, unknown>[] }
type ListingArtifacts = { elements?: ScreenshotElements; screenshot?: string; domSnapshot?: ListingDomSnapshot; accessibilityTree?: ListingAccessibilityTree; readableText?: string; captureStartedAt?: string; capturedAt?: string; finalUrl?: string; documentStable?: boolean }
export type ListingCapture = ListingCandidate & ListingArtifacts & { status: 'captured' | 'failed'; tabId?: number; error?: string; artifactErrors?: Record<string, string>; executionTabSelected: boolean }

export const collectListingsExpression = `(() => {
  const cards = Array.from(document.querySelectorAll('article.placard, [data-listingid], [data-listing-id]'));
  const heading = Array.from(document.querySelectorAll('h1')).map(node => node.textContent).join(' ');
  // The live H1 uses "in New York NY" even when the document title says "New York City".
  const cityHeadingVerified = /\\bnew york city\\b|\\bnyc\\b|\\bin\\s+new york\\s*,?\\s+ny\\b/i.test(heading);
  const appliedFilterVerified = /^\\/(?:apartments\\/)?new-york-ny\\/under-2500\\/?$/i.test(location.pathname) && /under\\s*\\$?\\s*2,?500\\b/i.test(heading) && cityHeadingVerified;
  const seen = new Set(); const candidates = []; const skipped = [];
  for (const card of cards) {
    const title = (card.querySelector('.property-title, .propertyTitle, [itemprop="name"]')?.textContent || '').trim().slice(0, 120);
    const address = (card.querySelector('.property-address, .propertyAddress, [itemprop="address"]')?.textContent || '').trim().slice(0, 200);
    const priceElement = card.querySelector('.property-pricing, .price-range, .priceRange, [data-testid="property-price"], [itemprop="price"]');
    const pricing = (priceElement?.innerText || priceElement?.textContent || '').replace(/\\u00a0/g, ' ').trim();
    const rentLine = pricing.split(/\\r?\\n/).map(line => line.trim()).find(line => /^(?:from\\s*|starting(?:\\s+at)?\\s*)?\\$/.test(line) && !/\\b(deposit|fee|off)\\b/i.test(line)) || '';
    const prices = Array.from(rentLine.matchAll(/\\$\\s*([\\d,]+(?:\\.\\d{2})?)/g), match => Number(match[1].replace(/,/g, ''))).filter(price => price > 0);
    const advertisedRent = prices.length ? Math.min(...prices) : null;
    const link = Array.from(card.querySelectorAll('a[href]')).map(anchor => {
      try { return new URL(anchor.getAttribute('href'), location.href); } catch { return null; }
    }).find(url => url && url.origin === location.origin && /^\\/[^/]+\\/[a-z0-9]{7}\\/?$/i.test(url.pathname));
    let reason = '';
    if (!link) reason = 'No supported listing detail link';
    else if (!/\\b(New York|Manhattan|Brooklyn|Queens|Bronx|Staten Island|Long Island City|Astoria|Flushing|Jamaica)\\s*,?\\s+NY\\b/i.test(address)) reason = 'NYC address not verified';
    else if (/\\b(week|night|day|daily|weekly)\\b/i.test(rentLine)) reason = 'Non-monthly rent displayed';
    else if (advertisedRent !== null && advertisedRent >= 2500) reason = 'Starting rent is not under $2,500';
    else if (advertisedRent === null && !appliedFilterVerified) reason = priceElement ? 'Rent text unreadable and site filter not verified' : 'Rent element missing and site filter not verified';
    if (reason) { if (skipped.length < 20) skipped.push({ title, reason, address, pricingText: pricing.slice(0, 240) }); continue; }
    link.search = ''; link.hash = '';
    if (seen.has(link.href)) continue;
    seen.add(link.href);
    candidates.push({ url: link.href, title, address, advertisedRent, priceEvidence: advertisedRent === null ? 'site-filter' : 'card' });
  }
  return { scanned: cards.length, matching: candidates.length, appliedFilterVerified, candidates: candidates.slice(0, 5), skipped };
})()`

export async function captureListingPages(api: typeof chrome, candidates: ListingCandidate[], windowId: number | undefined, wasActivated: (id: number) => boolean): Promise<ListingCapture[]> {
  const results: ListingCapture[] = []
  for (const candidate of candidates.slice(0, 5)) {
    let tabId: number | undefined
    let attached = false
    let selected = false
    const artifacts: ListingArtifacts = {}
    const artifactErrors: Record<string, string> = {}
    try {
      const tab = await api.tabs.create({ url: candidate.url, windowId, active: false })
      tabId = tab.id
      selected = tab.active
      if (tabId === undefined) throw new Error('Chrome returned no listing tab ID')
      await api.debugger.attach({ tabId }, '1.3')
      attached = true
      const deadline = Date.now() + 20000
      let lastLoadError = ''
      while (true) {
        let state: { listingReady: boolean; url: string; blocked: boolean } | undefined
        try {
          const response = await api.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
            expression: `({ listingReady: document.readyState === 'complete' && location.href !== 'about:blank' && !!document.body?.innerText.trim(), url: location.href, blocked: /access denied|verify you are human|captcha/i.test(document.title + ' ' + (document.body?.innerText || '').slice(0, 500)) })`, returnByValue: true, timeout: 5000,
          }) as { result?: { value?: typeof state } }
          state = response.result?.value
        } catch (error) { lastLoadError = error instanceof Error ? error.message : 'Page evaluation unavailable during navigation' }
        if (state?.listingReady) {
          if (state.blocked) throw new Error('Listing page requires access verification')
          const expected = new URL(candidate.url)
          const actual = new URL(state.url)
          if (actual.origin !== expected.origin || actual.pathname.split('/').filter(Boolean).at(-1) !== expected.pathname.split('/').filter(Boolean).at(-1)) throw new Error('Listing redirected to a different page')
          break
        }
        if (Date.now() >= deadline) throw new Error(`Listing did not finish loading within 20 seconds${lastLoadError ? ': ' + lastLoadError : ''}`)
        await new Promise(resolve => setTimeout(resolve, 300))
      }
      // Give the initial viewport a bounded opportunity to finish rendering images.
      await api.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
        expression: `Promise.race([Promise.all(Array.from(document.images).filter(image => image.getBoundingClientRect().top < innerHeight).map(image => image.decode().catch(() => {}))), new Promise(resolve => setTimeout(resolve, 1500))]).then(() => true)`, awaitPromise: true, returnByValue: true, timeout: 2500,
      })
      async function identity() {
        const response = await api.debugger.sendCommand({ tabId }, 'Runtime.evaluate', { expression: `({ captureIdentity: true, url: location.href, timeOrigin: performance.timeOrigin })`, returnByValue: true, timeout: 5000 }) as { result?: { value?: { url: string; timeOrigin: number } } }
        if (!response.result?.value || typeof response.result.value.timeOrigin !== 'number') throw new Error('Could not verify the listing document identity')
        return response.result.value
      }
      const before = await identity()
      artifacts.finalUrl = before.url
      artifacts.captureStartedAt = new Date().toISOString()
      // Capture independently so a failed artifact does not discard the others.
      async function capturePart(name: string, operation: () => Promise<void>) {
        try { await operation() }
        catch (error) { artifactErrors[name] = error instanceof Error ? error.message : 'Capture failed' }
      }
      await capturePart('text', async () => {
        const response = await api.debugger.sendCommand({ tabId }, 'Runtime.evaluate', { expression: `({ listingText: document.body?.innerText.trim() ?? '' })`, returnByValue: true, timeout: 5000 }) as { result?: { value?: { listingText?: string } }; exceptionDetails?: unknown }
        const text = response.result?.value?.listingText
        if (response.exceptionDetails || typeof text !== 'string' || !text.trim()) throw new Error('Chrome returned no readable listing text')
        artifacts.readableText = text
      })
      await capturePart('dom', async () => {
        const snapshot = await api.debugger.sendCommand({ tabId }, 'DOMSnapshot.captureSnapshot', { computedStyles: [], includeDOMRects: true, includePaintOrder: true }) as ListingDomSnapshot
        if (!Array.isArray(snapshot.documents) || !snapshot.documents.length || !Array.isArray(snapshot.strings)) throw new Error('Chrome returned no DOM snapshot')
        artifacts.domSnapshot = snapshot
      })
      await capturePart('accessibility', async () => {
        await api.debugger.sendCommand({ tabId }, 'Accessibility.enable')
        const tree = await api.debugger.sendCommand({ tabId }, 'Accessibility.getFullAXTree', {}) as ListingAccessibilityTree
        if (!Array.isArray(tree.nodes) || !tree.nodes.length) throw new Error('Chrome returned no accessibility tree')
        artifacts.accessibilityTree = tree
      })
      await capturePart('screenshot', async () => {
        const capture = await annotatedScreenshot(api, tabId!)
        artifacts.screenshot = capture.screenshot
        artifacts.elements = capture.elements
      })
      await capturePart('consistency', async () => {
        const after = await identity()
        artifacts.documentStable = before.url === after.url && before.timeOrigin === after.timeOrigin
        if (!artifacts.documentStable) throw new Error('The listing navigated or reloaded between captures; these artifacts are not a verified set')
      })
      artifacts.capturedAt = new Date().toISOString()
      selected ||= wasActivated(tabId) || (await api.tabs.get(tabId)).active
      const incomplete = Object.keys(artifactErrors).length > 0
      results.push({ ...candidate, ...artifacts, tabId, status: incomplete ? 'failed' : 'captured', ...(incomplete ? { artifactErrors, error: Object.entries(artifactErrors).map(([name, error]) => `${name}: ${error}`).join('; ') } : {}), executionTabSelected: selected })
    } catch (error) {
      if (tabId !== undefined) selected ||= wasActivated(tabId)
      results.push({ ...candidate, ...artifacts, tabId, status: 'failed', error: error instanceof Error ? error.message : 'Listing capture failed', ...(Object.keys(artifactErrors).length ? { artifactErrors } : {}), executionTabSelected: selected })
    } finally {
      if (attached && tabId !== undefined) {
        try { await api.debugger.detach({ tabId }) } catch { /* Tab may have been closed. */ }
      }
    }
  }
  return results
}
