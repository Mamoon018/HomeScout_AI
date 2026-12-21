import { useLayoutEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { useStartApartmentSearch } from '@/features/apartment-search/hooks/useStartApartmentSearch'
import { OliveSiteHeader } from '@/components/olive-site-header'
import { PageStepLink } from '@/components/page-step-link'
import '@/features/auth/components/olive-hero.css'
import { useUnauthenticatedRedirect } from '@/features/auth/hooks/useUnauthenticatedRedirect'
import { useWelcomeMessage } from '@/features/auth/hooks/useWelcomeMessage'
import { NeighborhoodBriefComposer } from '@/features/composer/components/neighborhood-brief-composer'
import { R1Stage } from '@/features/r1-interpretation/components/r1-stage'
import { useR1Run } from '@/features/r1-interpretation/hooks/useR1Run'
import { R1_TIMING } from '@/features/r1-interpretation/utils/timing'
import { cn } from '@/lib/utils'
import { useDocumentClasses } from '@/lib/useDocumentClasses'

const HOME_THEME = ['theme-olive']

const ANNOUNCEMENTS = {
  idle: '',
  extracting: 'Reading your brief.',
  asking: 'Reading done. One question needs your answer.',
  planning: 'Deciding what to look for.',
  done: 'Done. The plan of what to look for is ready.',
} as const

/** Authenticated homepage. Greeting comes from the identity-scoped welcome API. */
export function HomePage() {
  // A 401 from the welcome or run endpoints (that refreshing did not fix) sends the renter to sign in.
  const onUnauthenticated = useUnauthenticatedRedirect()
  const message = useWelcomeMessage(onUnauthenticated)
  const run = useR1Run({ onUnauthenticated })
  const apartmentSearch = useStartApartmentSearch(run.brief, run.site)
  const composerRef = useRef<HTMLDivElement>(null)
  const composerStartTop = useRef<number | null>(null)
  const [composerGeneration, setComposerGeneration] = useState(0)

  function startOver() {
    run.startOver()
    composerStartTop.current = null
    setComposerGeneration((generation) => generation + 1)
  }

  useLayoutEffect(() => {
    if (composerGeneration > 0) composerRef.current?.querySelector('textarea')?.focus()
  }, [composerGeneration])

  // Olive Glass theme for the Home page.
  useDocumentClasses(HOME_THEME)

  // While the heading fades the layout hasn't changed yet: remember where the composer is.
  useLayoutEffect(() => {
    if (run.headingState === 'fading') {
      composerStartTop.current = composerRef.current?.getBoundingClientRect().top ?? null
    }
  }, [run.headingState])

  // After the layout jumps to the top, slide the composer from its old spot (FLIP).
  useLayoutEffect(() => {
    const el = composerRef.current
    const startTop = composerStartTop.current
    if (!run.movedUp || !el || startTop === null) {
      return
    }
    composerStartTop.current = null
    const delta = startTop - el.getBoundingClientRect().top
    if (delta !== 0 && typeof el.animate === 'function') {
      el.animate([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
        duration: R1_TIMING.composerMove,
        easing: 'cubic-bezier(0, 0, 0.2, 1)',
      })
    }
  }, [run.movedUp])

  const announcement = ANNOUNCEMENTS[run.phase]

  return (
    <div className="flex min-h-svh flex-col">
      <div className="mx-auto w-full max-w-[1440px] px-6 pt-10 md:px-10 xl:px-[30px]">
        <OliveSiteHeader />
      </div>
      <main
        className={cn(
          // No background here: the themed <body> gradient shows through.
          'flex flex-1 flex-col items-center gap-8 px-4 py-12 text-foreground',
          run.movedUp ? 'justify-start' : 'justify-center',
        )}
      >
        {/* P1 — welcome heading: fades on the first search, then leaves the layout */}
        <div
          hidden={run.headingState === 'hidden'}
          className={cn(
            // Same width as the composer column so the heading stays on one line.
            'w-full max-w-[770px] text-center transition-opacity duration-200 ease-Easing-Out',
            run.headingState === 'fading' && 'opacity-0',
          )}
        >
          {/* Shown once the welcome API confirms the session; the copy itself is fixed. */}
          {message ? (
            // Same voice as the sign-in hero: Manrope line, Fraunces italic keyword in the accent.
            <h1 className="oh-primary m-0 text-(--fs-ink)">
              Start your <em className="oh-keyword">Homescout</em>
            </h1>
          ) : null}
        </div>

        {/* Once R1 starts, the composer widens to the breakdown's width so the two line up. */}
        <div
          className={cn(
            'flex w-full flex-col gap-6 transition-[max-width] duration-400 ease-Easing-Out motion-reduce:transition-none',
            run.movedUp ? 'max-w-[1120px]' : 'max-w-[770px]',
          )}
        >
          {/* P2 — composer */}
          <div ref={composerRef}>
            <NeighborhoodBriefComposer
              key={composerGeneration}
              locked={run.locked}
              onSubmit={run.start}
              error={run.composerError}
              onEdit={run.clearComposerError}
              // The composer caps itself at 770px; lift that once R1 starts so it fills the wrapper.
              className={run.movedUp ? 'max-w-none' : undefined}
            />
          </div>
        </div>

        <R1Stage
          site={run.site}
          onSiteChange={run.selectSite}
          runId={run.runId}
          phase={run.phase}
          extraction={run.extraction}
          plan={run.plan}
          questions={run.questions}
          asked={run.asked}
          answers={run.answers}
          onSubmitAnswers={run.submitAnswers}
          notice={run.notice}
          waiting={run.waiting}
          hasBrief={run.brief !== ''}
          onRetry={run.retry}
          onStartAgain={run.startAgain}
          onReload={run.reload}
          leaving={run.resetting}
        />

        {/* Next step: shown only once the plan is final. */}
        {run.phase === 'done' && !run.resetting ? (
          <nav aria-label="Next steps" className="flex w-full max-w-[1120px] flex-col-reverse gap-3 sm:flex-row sm:justify-between">
            <PageStepLink to="/home" direction="back" onClick={startOver}>
              Start Over
            </PageStepLink>
            <div className="flex flex-col items-end gap-2">
              <Button size="lg" disabled={!apartmentSearch.canStart} onClick={apartmentSearch.start}>
                Start Apartment Search
              </Button>
              {!run.brief ? <p className="text-sm text-muted-foreground">Your original brief is unavailable in this tab. Start Over to write a new brief.</p>
                : !run.site ? <p className="text-sm text-muted-foreground">Select a website above to start your search.</p> : null}
              {apartmentSearch.error ? <p role="alert" className="text-sm text-destructive">{apartmentSearch.error}</p> : null}
            </div>
            {/* Keep the proximity route and connection available for later use. */}
            <span hidden><PageStepLink to="/proximity_info" direction="forward">
              Let&apos;s get Proximity Analysis
            </PageStepLink></span>
          </nav>
        ) : null}
        <p aria-live="polite" className="sr-only">
          {announcement}
        </p>
      </main>
    </div>
  )
}
