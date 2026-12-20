import { observedLinkUrl } from '../src/features/apartment-search/utils/targetSites'

export type ListingLinkProbe = {
  relation: 'self' | 'ancestor' | 'none'; raw_href: string | null; absolute_href: string | null;
  accepted_href: string | null; url_rejection: 'missing_href' | 'unsupported_site' | null;
  nested_links: { raw_href: string | null; accepted_href: string | null }[];
}
export type ListingLinkDiagnosis = {
  element_id: number;
  code: 'OK' | 'ELEMENT_NOT_CAPTURED' | 'ELEMENT_REPLACED' | 'ELEMENT_CHANGED' | 'WRONG_DOCUMENT'
    | 'LISTING_URL_CHANGED' | 'NESTED_LISTING_LINK' | 'LISTING_HREF_MISSING' | 'LISTING_URL_UNRECOGNIZED'
    | 'LISTING_LINK_MISSING' | 'ELEMENT_OUTSIDE_VIEWPORT' | 'ELEMENT_HIDDEN';
  captured_in_inventory: boolean; captured: ListingLinkProbe | null; current: ListingLinkProbe | null;
}

/** Inspection only: descendant links are evidence, never automatic replacement targets. */
export function probeListingLink(node: HTMLElement, targetSite: string): ListingLinkProbe {
  const anchor = node instanceof HTMLAnchorElement ? node : node.closest('a[href]')
  const actual = anchor instanceof HTMLAnchorElement ? anchor : null
  const raw_href = actual?.getAttribute('href') ?? null
  const absolute_href = raw_href ? actual!.href : null
  const accepted_href = absolute_href ? observedLinkUrl(absolute_href, targetSite) : null
  const nested_links: ListingLinkProbe['nested_links'] = []
  if (!accepted_href) {
    for (const candidate of node.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      nested_links.push({ raw_href: candidate.getAttribute('href'), accepted_href: observedLinkUrl(candidate.href, targetSite) })
      if (nested_links.length >= 8) break
    }
  }
  return { relation: actual === node ? 'self' : actual ? 'ancestor' : 'none', raw_href, absolute_href, accepted_href,
    url_rejection: accepted_href ? null : !absolute_href ? 'missing_href' : 'unsupported_site', nested_links }
}

export function diagnoseListingReference(element_id: number, saved: {
  node: HTMLElement; href: string | null; probe: ListingLinkProbe; signature: string;
} | undefined, currentSignature: string | null, currentHref: string | null, targetSite: string,
captured_in_inventory: boolean): ListingLinkDiagnosis {
  const node = saved?.node
  const current = node?.isConnected && node.ownerDocument === document ? probeListingLink(node, targetSite) : null
  let code: ListingLinkDiagnosis['code'] = 'OK'
  if (!saved) code = 'ELEMENT_NOT_CAPTURED'
  else if (!node?.isConnected) code = 'ELEMENT_REPLACED'
  else if (node.ownerDocument !== document) code = 'WRONG_DOCUMENT'
  else if (saved.signature !== currentSignature) code = 'ELEMENT_CHANGED'
  else if (saved.href ? currentHref !== saved.href
    : saved.probe.raw_href !== current?.raw_href || saved.probe.absolute_href !== current?.absolute_href) code = 'LISTING_URL_CHANGED'
  else if (!saved.href) {
    code = saved.probe.nested_links.some(link => link.accepted_href) ? 'NESTED_LISTING_LINK'
      : saved.probe.relation === 'none' ? 'LISTING_LINK_MISSING'
      : saved.probe.url_rejection === 'missing_href' ? 'LISTING_HREF_MISSING' : 'LISTING_URL_UNRECOGNIZED'
  } else {
    // Keep the resolver's existing viewport/visibility policy while explaining its failures.
    const rect = node.getBoundingClientRect()
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight) code = 'ELEMENT_OUTSIDE_VIEWPORT'
    else if (getComputedStyle(node).visibility !== 'visible') code = 'ELEMENT_HIDDEN'
  }
  return { element_id, code, captured_in_inventory, captured: saved?.probe ?? null, current }
}
