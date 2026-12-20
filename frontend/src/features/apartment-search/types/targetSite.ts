/** Canonical homepage identities shared by the page and original extension. */
export const TARGET_SITES = ['https://www.apartments.com/', 'https://www.wg-gesucht.de/'] as const
export type TargetSite = typeof TARGET_SITES[number]
export const TARGET_SITE_OPTIONS = [
  { value: TARGET_SITES[0], label: 'Apartments.com', id: 'apartments-site' },
  { value: TARGET_SITES[1], label: 'WG-Gesucht', id: 'wg-gesucht-site' },
] as const
