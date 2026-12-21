import { useId, useRef, useState } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, HouseIcon, ImageIcon, LinkIcon, MapPinIcon, StarIcon, TreesIcon } from 'lucide-react'

import { TARGET_SITE_OPTIONS, type TargetSite } from '@/features/apartment-search/types/targetSite'
import type { ApartmentRequirement } from '@/features/r1-interpretation/types/r1'

import './apartment-outlook.css'

const PAGE_SIZE = 6
const OUTPUTS = [
  { label: 'Link', icon: LinkIcon },
  { label: 'Pictures', icon: ImageIcon },
  { label: 'Address', icon: MapPinIcon },
  { label: 'Apartment quality score', icon: StarIcon },
  { label: 'Neighborhood quality score', icon: TreesIcon },
]
const LOGOS = {
  'apartments-site': '/logos/apartments-com.svg',
  'wg-gesucht-site': '/logos/wg-gesucht.svg',
}

/** Render the search plan and report website choices to the interpretation workflow. */
export function ApartmentOutlook({ requirements, site: controlledSite, onSiteChange }: {
  requirements: ApartmentRequirement[]
  site?: TargetSite | null
  onSiteChange?: (site: TargetSite) => void
}) {
  const id = useId()
  const [localSite, setLocalSite] = useState<TargetSite | null>(null)
  const site = controlledSite === undefined ? localSite : controlledSite
  const selectedWebsite = TARGET_SITE_OPTIONS.find((option) => option.value === site)
  const [page, setPage] = useState(0)
  const listRef = useRef<HTMLOListElement>(null)
  const lastPage = Math.max(0, Math.ceil(requirements.length / PAGE_SIZE) - 1)
  const currentPage = Math.min(page, lastPage)
  const offset = currentPage * PAGE_SIZE
  const visible = requirements.slice(offset, offset + PAGE_SIZE)
  const range = requirements.length ? `${offset + 1}–${offset + visible.length} of ${requirements.length}` : '0 checks'

  function changePage(next: number) {
    setPage(next)
    listRef.current?.scrollTo?.({ top: 0 })
  }

  return (
    <section aria-labelledby={`${id}-title`} className="apartment-outlook my-5 rounded-[22px] border border-Border-Subtle bg-Surface-Primary shadow-(--fs-panel-shadow) backdrop-blur-xl">
      <header className="apartment-outlook-header">
        <div className="apartment-outlook-title">
          <HouseIcon aria-hidden="true" className="size-5 shrink-0" />
          <div>
            <h2 id={`${id}-title`}>Apartment Outlook</h2>
            <p>The home we&apos;ll look for.</p>
          </div>
        </div>

      </header>

      <div className="apartment-outlook-body">
        <section className="apartment-outlook-requirements" aria-labelledby={`${id}-requirements`}>
          <div className="apartment-outlook-section-heading">
            <h3 id={`${id}-requirements`}>Apartment requirements</h3>
            <span>{requirements.length} {requirements.length === 1 ? 'check' : 'checks'}</span>
          </div>
          {requirements.length ? (
            <ol ref={listRef} start={offset + 1} aria-label="Apartment requirements" tabIndex={0} className="apartment-outlook-list" key={currentPage}>
              {visible.map((item) => <li key={item.id} title={`From your brief: “${item.source_quote}”`}>{item.description}</li>)}
            </ol>
          ) : (
            <p className="apartment-outlook-empty">No apartment requirements stated in this brief.</p>
          )}
          <nav aria-label="Apartment requirements pages" className="apartment-outlook-pages">
            <span role="status" aria-live="polite">{range}</span>
            <div>
              <button type="button" aria-label="Previous apartment requirements" disabled={currentPage === 0} onClick={() => changePage(currentPage - 1)}><ChevronLeftIcon aria-hidden="true" className="size-4" /></button>
              <button type="button" aria-label="Next apartment requirements" disabled={currentPage === lastPage} onClick={() => changePage(currentPage + 1)}>Next <ChevronRightIcon aria-hidden="true" className="size-4" /></button>
            </div>
          </nav>
        </section>

        <section className="apartment-outlook-results" aria-labelledby={`${id}-results`}>
          <h3 id={`${id}-results`}>What you will receive</h3>
          <p>Planned listing details and later analysis.</p>
          <ul aria-label="Planned apartment results" className="apartment-outlook-outputs">
            {OUTPUTS.map(({ label, icon: Icon }) => <li key={label}><Icon aria-hidden="true" className="size-4 shrink-0" />{label}</li>)}
          </ul>
          <p className="apartment-outlook-note">A preview of the search plan. No listings or scores yet.</p>
        </section>
        <fieldset className="apartment-outlook-sites" data-has-selection={Boolean(selectedWebsite)} aria-describedby={`${id}-website-hint`}>
          <legend>
            <span>Where should we search?</span>
            <span className="apartment-outlook-choice-badge" aria-hidden="true">
              {selectedWebsite ? 'Selected' : 'Your choice'}
            </span>
          </legend>
          <p id={`${id}-website-hint`} className="apartment-outlook-website-hint">
            Select one of the websites below.
          </p>
          <div className="apartment-outlook-site-grid">
            {TARGET_SITE_OPTIONS.map((option) => (
              <div key={option.id} className="apartment-outlook-site" data-selected={site === option.value}>
                <label>
                  <img src={LOGOS[option.id]} width="90" height="22" alt="" />
                  <span className="sr-only">{option.label}</span>
                  <input type="radio" name={`${id}-website`} value={option.value} checked={site === option.value} onChange={() => { setLocalSite(option.value); onSiteChange?.(option.value) }} />
                </label>
                <a href={option.value} target="_blank" rel="noopener noreferrer" aria-label={`Visit ${option.label} (opens in a new tab)`}>
                  {new URL(option.value).hostname}
                </a>
              </div>
            ))}
          </div>
          <p className="apartment-outlook-site-status" role="status" aria-live="polite">
            {selectedWebsite ? `${selectedWebsite.label} selected` : 'No website selected'}
          </p>
        </fieldset>
      </div>
    </section>
  )
}
