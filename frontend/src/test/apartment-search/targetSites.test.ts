import { isTargetSiteUrl, observedLinkUrl, listingIdentity } from '@/features/apartment-search/utils/targetSites'

it.each([
  'https://www.wg-gesucht.de/14393093.html',
  'https://www.wg-gesucht.de/wg-zimmer-in-Berlin.14393093.html?ref=search',
  'https://www.wg-gesucht.de/en/1-zimmer-wohnungen-in-Berlin.14393093.html',
  'https://www.apartments.com/fixture/abc1234/?unit=1',
  'https://www.wg-gesucht.de/wg-zimmer-in-Frankfurt-am-Main.41.0.1.0.html?asset_id=14058975&pu=17977258',
  'https://www.wg-gesucht.de/angebot/14058975',
  'https://www.apartments.com/any/new-format?listing=room-1',
  'https://www.wg-gesucht.de/wg-zimmer-in-Berlin.8.0.1.1.html',
  'https://www.wg-gesucht.de/mein-wg-gesucht.html',
  'https://www.wg-gesucht.de/',
])('recognizes observed detail links: %s', value => {
  expect(observedLinkUrl(value)).toBe(value)
})

it.each([
  'http://www.wg-gesucht.de/14393093.html',
  'javascript:alert(1)',
  'mailto:owner@example.test',
  'https://www.wg-gesucht.de.evil.test/14393093.html',
  'https://user:pass@www.wg-gesucht.de/14393093.html',
  'https://www.wg-gesucht.de:9443/14393093.html',
])('rejects unusable protocols, credentials and other sites: %s', value => {
  expect(observedLinkUrl(value)).toBeNull()
})

it('restricts navigation and captured listing links to the selected site', () => {
  const wg = 'https://www.wg-gesucht.de/'
  expect(isTargetSiteUrl(`${wg}wg-zimmer-in-Berlin.8.0.1.0.html`, wg)).toBe(true)
  expect(isTargetSiteUrl('https://www.apartments.com/', wg)).toBe(false)
  expect(observedLinkUrl('https://www.apartments.com/fixture/abc1234/', wg)).toBeNull()
})

it('accepts descriptive redirects only when the listing identity matches', () => {
  expect(listingIdentity('https://www.wg-gesucht.de/14393093.html')).toBe(listingIdentity('https://www.wg-gesucht.de/wg-zimmer-in-Berlin.14393093.html'))
  expect(listingIdentity('https://www.wg-gesucht.de/14393094.html')).not.toBe(listingIdentity('https://www.wg-gesucht.de/14393093.html'))
  expect(listingIdentity('https://www.wg-gesucht.de/wg-zimmer-in-Berlin.8.0.1.0.html?asset_id=14393093'))
    .toBe(listingIdentity('https://www.wg-gesucht.de/14393093.html'))
  expect(listingIdentity('https://www.wg-gesucht.de/new-route?room=abc')).toBeNull()
  expect(observedLinkUrl('https://www.wg-gesucht.de/new-route?room=abc')).not.toBeNull()
})
