beforeEach(() => { vi.stubGlobal('__PROBE_TAGGER__', '') })
/// <reference types="chrome" />
import { captureListingPages, collectListingsExpression, type ListingCandidate, type ListingSelection } from '../../../../browser-extension/src/listingProbe'
import { backgroundProbeResultsExpression } from '../../../../browser-extension/src/backgroundProbe'

const card = (id: string, address = 'New York, NY 10001', price = '$2,400', href = `/test-apartment/${id}/`) => `<article class="placard" data-listingid="${id}"><a class="property-link" href="${href}"><span class="property-title">Apartment ${id}</span></a><p class="property-address">${address}</p><p class="property-pricing">${price}</p></article>`
const select = () => new Function(`return (${collectListingsExpression})`)() as ListingSelection
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); history.replaceState(null, '', '/'); vi.restoreAllMocks(); vi.useRealTimers() })

it('selects the first five unique NYC listings with advertised starting rent strictly below $2,500', () => {
  document.body.innerHTML = card('aaaaaa0', 'Mount Vernon, NY 10552') + card('aaaaaa1', 'West New York, NJ 07093') + card('aaaaaa2', 'New York, NY 10001', '$2,500') + card('aaaaaa3', 'Brooklyn, NY 11201', 'Call for Rent') + card('aaaaaa4', 'New York, NY 10001', '$900 / week') + card('aaaaaa5', 'New York, NY 10001', '$2,000', 'https://other.example/test/aaaaaa5/') + Array.from({ length: 7 }, (_, index) => card(`bbbbbb${index}`, index ? 'Brooklyn, NY 11201' : 'New York, NY 10001', '$2,100 - $3,000')).join('') + card('bbbbbb0')
  const result = select()
  expect(result.matching).toBe(7)
  expect(result.candidates).toHaveLength(5)
  expect(result.candidates.map(item => item.title)).toEqual(Array.from({ length: 5 }, (_, index) => `Apartment bbbbbb${index}`))
  expect(result.candidates.every(item => item.advertisedRent === 2100)).toBe(true)
  expect(result.skipped.map(item => item.reason)).toEqual(expect.arrayContaining(['NYC address not verified', 'Starting rent is not under $2,500', 'Rent text unreadable and site filter not verified', 'Non-monthly rent displayed', 'No supported listing detail link']))
})

it('returns only available verified matches instead of filling the quota with unknown properties', () => {
  document.body.innerHTML = card('aaaaaa1') + card('aaaaaa2', '', '$1,500')
  expect(select()).toMatchObject({ matching: 1, candidates: [{ advertisedRent: 2400 }], skipped: [{ reason: 'NYC address not verified' }] })
})

it('uses a confirmed NYC/under-$2,500 site filter for unreadable prices without inventing rent', () => {
  history.replaceState(null, '', '/apartments/new-york-ny/under-2500/')
  document.body.innerHTML = '<h1>Apartments for Rent under $2,500 in New York City, NY</h1>' + card('aaaaaa1').replace('property-pricing', 'unknown-price-layout') + card('aaaaaa2', 'New York, NY 10001', '$2,700') + card('aaaaaa3', 'Mount Vernon, NY 10552', 'Call for Rent')
  expect(select()).toMatchObject({ appliedFilterVerified: true, matching: 1, candidates: [{ advertisedRent: null, priceEvidence: 'site-filter' }], skipped: [{ reason: 'Starting rent is not under $2,500' }, { reason: 'NYC address not verified' }] })
})

it('requires both the exact applied filter and a city/price heading before trusting missing prices', () => {
  document.body.innerHTML = '<h1>Apartments in New York City under $2,500</h1>' + card('aaaaaa1').replace('property-pricing', 'unknown-price-layout')
  expect(select()).toMatchObject({ appliedFilterVerified: false, matching: 0 })
  expect(select().skipped[0]).toMatchObject({ reason: 'Rent element missing and site filter not verified', pricingText: '' })
  history.replaceState(null, '', '/apartments/new-york-ny/under-2500/')
  document.querySelector('h1')!.textContent = 'Apartments for Rent in New York'
  expect(select()).toMatchObject({ appliedFilterVerified: false, matching: 0 })
})

it.each(['New York NY', 'New York, NY', 'New York City NY'])('accepts the verified city filter with the live heading %s and unreadable card prices', city => {
  history.replaceState(null, '', '/apartments/new-york-ny/under-2500/?ss=Apartments+in+New+York+City&ssps=2')
  const addresses = ['3745 Riverdale Ave, The Bronx, NY 10463', '5959 Broadway, Bronx, NY 10463', '1680 Pelham Pkwy S, Bronx, NY 10461', '215 E 124th St, New York, NY 10035', '97 Columbia Heights, Brooklyn, NY 11201']
  document.body.innerHTML = `<h1>Apartments for Rent under $2,500 in ${city}</h1>` + addresses.map((address, index) => card(`aaaaaa${index}`, address).replace('property-pricing', 'unknown-price-layout')).join('') + card('aaaaaa5', 'Mount Vernon, NY 10552') + card('aaaaaa6', 'New York, NY 10001', '$2,700')
  const selection = select()
  expect(selection).toMatchObject({ appliedFilterVerified: true, matching: 5 })
  expect(selection.candidates).toHaveLength(5)
  expect(selection.candidates.every(candidate => candidate.advertisedRent === null && candidate.priceEvidence === 'site-filter')).toBe(true)
  expect(selection.skipped.map(item => item.reason)).toEqual(['NYC address not verified', 'Starting rent is not under $2,500'])
})

it.each([
  ['/apartments/new-york-ny/under-2500/', 'Apartments for Rent under $2,500 in New York State'],
  ['/apartments/new-york-ny/under-2500/', 'Apartments for Rent under $2,500 in West New York NY'],
  ['/apartments/new-york-ny/under-2500/', 'Apartments for Rent under $2,500 in New York Mills NY'],
  ['/apartments/new-york-ny/under-2500/', 'Apartments for Rent under $2,500 in Albany NY'],
  ['/apartments/ny/under-2500/', 'Apartments for Rent under $2,500 in New York NY'],
  ['/apartments/new-york-ny/under-3000/', 'Apartments for Rent under $2,500 in New York NY'],
  ['/other/apartments/new-york-ny/under-2500/', 'Apartments for Rent under $2,500 in New York NY'],
])('does not trust missing prices for a mismatched city/filter: %s / %s', (path, heading) => {
  history.replaceState(null, '', path)
  document.body.innerHTML = `<h1>${heading}</h1>` + card('aaaaaa1').replace('property-pricing', 'unknown-price-layout')
  expect(select()).toMatchObject({ appliedFilterVerified: false, matching: 0 })
})

it('parses the actual rent line without rejecting separate deposit/day disclaimers', () => {
  document.body.innerHTML = card('aaaaaa1', 'New York, NY 10001', '$2,400 - $3,000\nSecurity deposit $2,400; apply today')
  expect(select()).toMatchObject({ matching: 1, candidates: [{ advertisedRent: 2400, priceEvidence: 'card' }] })
})

it('recognizes AI listing pages without equating a statewide heading with NYC', () => {
  vi.spyOn(document, 'readyState', 'get').mockReturnValue('complete')
  document.body.innerHTML = '<h1>Apartments for Rent in New York</h1>' + card('aaaaaa1')
  const result = new Function(`return (${backgroundProbeResultsExpression})`)()
  expect(result).toMatchObject({ resultsLoaded: true, cityScope: 'state-or-unclear', listingCount: 1 })
  document.querySelector('h1')!.textContent = 'Apartments for Rent in New York City NY'
  expect(new Function(`return (${backgroundProbeResultsExpression})`)()).toMatchObject({ cityScope: 'city' })
})

function captureApi(blockFirst = false) {
  let nextId = 40
  let attached = 0
  let maxAttached = 0
  const urls = new Map<number, string>()
  const api = {
    tabs: { create: vi.fn(async ({ url }) => { urls.set(++nextId, url); return { id: nextId, active: false } }), get: vi.fn(async () => ({ active: false })) },
    debugger: {
      attach: vi.fn(async () => { maxAttached = Math.max(maxAttached, ++attached) }),
      detach: vi.fn(async () => { attached-- }),
      sendCommand: vi.fn(async ({ tabId }, method, params) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 }
        if (params?.contextId === 7) return { result: { value: params.expression.endsWith('.tag()') ? { url: 'https://www.apartments.com/', content: '[0]<button>Contact</button>' } : true } }
        if (method === 'Page.captureScreenshot') return { data: 'cG5n' }
        if (method === 'DOMSnapshot.captureSnapshot') return { documents: [{ documentURL: 0, nodes: { backendNodeId: [1], nodeName: [1] } }], strings: [urls.get(tabId), 'HTML'] }
        if (method === 'Accessibility.enable') return {}
        if (method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: 'root', backendDOMNodeId: 1, role: { value: 'RootWebArea' } }] }
        if (params?.expression?.includes('listingText:')) return { result: { value: { listingText: 'NYC apartment\n$2,400 per month\nAmenities & details' } } }
        if (params?.expression?.includes('captureIdentity:')) return { result: { value: { url: urls.get(tabId), timeOrigin: 1 } } }
        if (params?.expression?.includes('listingReady:')) return { result: { value: { listingReady: true, url: urls.get(tabId), blocked: blockFirst && tabId === 41 } } }
        return { result: { value: true } }
      }),
    },
  }
  return { api: api as unknown as typeof chrome, maxAttached: () => maxAttached }
}
const candidates: ListingCandidate[] = Array.from({ length: 6 }, (_, index) => ({ url: `https://www.apartments.com/nyc-apartment/aaaaaa${index}/`, title: `Listing ${index}`, address: 'New York, NY 10001', advertisedRent: 2400, priceEvidence: 'card' }))

it('captures five complete screenshot/DOM/accessibility/text sets sequentially without activation, detaching every debugger', async () => {
  const fixture = captureApi()
  const results = await captureListingPages(fixture.api, candidates, 8, () => false)
  expect(results).toHaveLength(5)
  expect(results.every(result => result.status === 'captured' && result.screenshot === 'data:image/png;base64,cG5n' && !result.executionTabSelected)).toBe(true)
  expect(results.every(result => result.domSnapshot?.documents.length === 1 && result.accessibilityTree?.nodes.length === 1 && result.documentStable)).toBe(true)
  expect(results.every(result => result.readableText === 'NYC apartment\n$2,400 per month\nAmenities & details')).toBe(true)
  expect(results[0]).toMatchObject({ finalUrl: candidates[0].url, captureStartedAt: expect.any(String), capturedAt: expect.any(String) })
  expect(Date.parse(results[0].capturedAt!)).toBeGreaterThanOrEqual(Date.parse(results[0].captureStartedAt!))
  expect(fixture.api.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 41 }, 'DOMSnapshot.captureSnapshot', { computedStyles: [], includeDOMRects: true, includePaintOrder: true })
  expect(fixture.api.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 41 }, 'Accessibility.getFullAXTree', {})
  expect(fixture.maxAttached()).toBe(1)
  expect(fixture.api.debugger.detach).toHaveBeenCalledTimes(5)
  expect(fixture.api.tabs.create).toHaveBeenNthCalledWith(1, { url: candidates[0].url, windowId: 8, active: false })
})

it.each(['dom', 'accessibility', 'text'])('keeps successful artifacts when %s fails, reports the error and continues to the next listing', async kind => {
  const fixture = captureApi()
  const original = vi.mocked(fixture.api.debugger.sendCommand).getMockImplementation()!
  vi.mocked(fixture.api.debugger.sendCommand).mockImplementation(async (...args) => {
    if (args[0].tabId === 41 && (kind === 'text' ? args[1] === 'Runtime.evaluate' && (args[2] as { expression?: string })?.expression?.includes('listingText:') : args[1] === (kind === 'dom' ? 'DOMSnapshot.captureSnapshot' : 'Accessibility.getFullAXTree'))) throw new Error('Artifact unavailable')
    return original(...args)
  })
  const results = await captureListingPages(fixture.api, candidates.slice(0, 2), 8, () => false)
  expect(results[0]).toMatchObject({ status: 'failed', screenshot: 'data:image/png;base64,cG5n', artifactErrors: { [kind]: 'Artifact unavailable' } })
  expect(kind === 'dom' ? results[0].accessibilityTree : results[0].domSnapshot).toBeDefined()
  expect(results[1]).toMatchObject({ status: 'captured', documentStable: true })
  expect(fixture.api.debugger.detach).toHaveBeenCalledTimes(2)
})

it('marks a blank text capture incomplete while preserving the other three artifacts', async () => {
  const fixture = captureApi()
  const original = vi.mocked(fixture.api.debugger.sendCommand).getMockImplementation()!
  vi.mocked(fixture.api.debugger.sendCommand).mockImplementation(async (...args) => {
    if (args[1] === 'Runtime.evaluate' && (args[2] as { expression?: string })?.expression?.includes('listingText:')) return { result: { value: { listingText: '  ' } } }
    return original(...args)
  })
  const results = await captureListingPages(fixture.api, candidates.slice(0, 1), 8, () => false)
  expect(results[0]).toMatchObject({ status: 'failed', screenshot: 'data:image/png;base64,cG5n', artifactErrors: { text: 'Chrome returned no readable listing text' } })
  expect(results[0].readableText).toBeUndefined()
  expect(results[0].domSnapshot).toBeDefined()
  expect(results[0].accessibilityTree).toBeDefined()
})

it('does not claim a consistent capture set when the listing reloads between artifacts', async () => {
  const fixture = captureApi()
  const original = vi.mocked(fixture.api.debugger.sendCommand).getMockImplementation()!
  let identities = 0
  vi.mocked(fixture.api.debugger.sendCommand).mockImplementation(async (...args) => {
    if (args[1] === 'Runtime.evaluate' && (args[2] as { expression?: string })?.expression?.includes('captureIdentity:')) return { result: { value: { url: candidates[0].url, timeOrigin: ++identities } } }
    return original(...args)
  })
  const results = await captureListingPages(fixture.api, candidates.slice(0, 1), 8, () => false)
  expect(results[0]).toMatchObject({ status: 'failed', documentStable: false, screenshot: 'data:image/png;base64,cG5n', artifactErrors: { consistency: expect.stringContaining('navigated or reloaded') } })
})

it('reports a blocked listing and continues with subsequent properties without inventing a capture', async () => {
  const fixture = captureApi(true)
  const results = await captureListingPages(fixture.api, candidates.slice(0, 2), 8, id => id === 42)
  expect(results[0]).toMatchObject({ status: 'failed', error: 'Listing page requires access verification' })
  expect(results[0].screenshot).toBeUndefined()
  expect(results[1]).toMatchObject({ status: 'captured', executionTabSelected: true })
  expect(fixture.api.debugger.detach).toHaveBeenCalledTimes(2)
})

it('waits through an execution-context replacement while a detail tab navigates', async () => {
  vi.useFakeTimers()
  const fixture = captureApi()
  vi.mocked(fixture.api.debugger.sendCommand).mockRejectedValueOnce(new Error('Execution context was destroyed'))
  const pending = captureListingPages(fixture.api, candidates.slice(0, 1), 8, () => false)
  await vi.runAllTimersAsync()
  expect(await pending).toMatchObject([{ status: 'captured' }])
  expect(fixture.api.debugger.detach).toHaveBeenCalledOnce()
})
