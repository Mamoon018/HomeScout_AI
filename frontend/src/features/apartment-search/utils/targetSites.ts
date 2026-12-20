import { TARGET_SITES } from '../types/targetSite'

/** URLs must stay on the selected canonical HTTPS site, including after navigation. */
export function isTargetSiteUrl(value: string, targetSite?: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !/[\s\\]/.test(value) &&
      TARGET_SITES.some(site => (!targetSite || site === targetSite) && new URL(site).origin === url.origin)
  } catch { return false }
}

/** Usable observed link candidate. The agent identifies listings; URL shape does not. */
export function observedLinkUrl(value: string, targetSite?: string): string | null {
  return isTargetSiteUrl(value, targetSite) ? new URL(value).href : null
}

/** Optional known identity hint for redirects, never an eligibility requirement. */
export function listingIdentity(value: string): string | null {
  const detail = observedLinkUrl(value)
  if (!detail) return null
  const url = new URL(detail)
  const asset = url.searchParams.get('asset_id')
  const id = url.hostname === 'www.wg-gesucht.de'
    ? asset && /^[1-9]\d*$/.test(asset) ? asset : url.pathname.match(/^\/(?:en\/)?(?:[^/.]+\.)?([1-9]\d*)\.html$/i)?.[1]
    : url.pathname.match(/^\/[^/]+\/([a-z0-9]{7})\/?$/i)?.[1]
  return id ? `${url.origin}/${id}` : null
}
