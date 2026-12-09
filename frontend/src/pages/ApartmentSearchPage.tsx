import { ArrowUpRightIcon, Building2Icon } from 'lucide-react'
import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { OliveSiteHeader } from '@/components/olive-site-header'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { SearchControls } from '@/features/apartment-search/components/search-controls'
import { SearchProgress } from '@/features/apartment-search/components/search-progress'
import { useApartmentSearch } from '@/features/apartment-search/hooks/useApartmentSearch'
import { useStageMessage } from '@/features/apartment-search/hooks/useStageMessage'
import type { ExtensionInitiationAdapter, TaskInputSnapshot } from '@/features/apartment-search/types/task'
import { useUnauthenticatedRedirect } from '@/features/auth/hooks/useUnauthenticatedRedirect'
import { useDocumentClasses } from '@/lib/useDocumentClasses'

export type ApartmentSearchPageProps = { adapter?: ExtensionInitiationAdapter; input?: TaskInputSnapshot; sampleInput?: boolean }
const THEME = ['theme-olive']

/** Prepared input arrives from composition; this screen owns no gathering workflow. */
export function ApartmentSearchPage({ adapter, input, sampleInput }: ApartmentSearchPageProps) {
  useDocumentClasses(THEME)
  useEffect(() => {
    const previous = document.title
    document.title = 'Apartment Search | HomeScout AI'
    return () => { document.title = previous }
  }, [])
  const onUnauthenticated = useUnauthenticatedRedirect()
  const controller = useApartmentSearch({ adapter, onUnauthenticated })
  const { state } = controller
  const occurrence = state.occurrences.at(-1)
  const message = useStageMessage({ taskId: state.task?.task_id ?? null, occurrence: occurrence?.key ?? null, stage: occurrence?.stage ?? null, eligible: controller.rotationEligible })
  // The submitted snapshot remains the visible brief while its outcome is uncertain/active.
  const brief = state.intent?.input ?? input
  return (
    <div className="flex min-h-svh flex-col">
      <div className="mx-auto w-full max-w-[1440px] px-5 pt-8 md:px-10"><OliveSiteHeader /></div>
      <main className="mx-auto flex w-full max-w-[1180px] flex-col gap-8 px-5 pt-12 pb-16 md:px-10 md:pt-16">
        <div className="flex flex-col gap-5">
          <Link to="/home" className="flex w-fit items-center gap-2 text-sm text-muted-foreground underline-offset-4 hover:underline">Your workspace<ArrowUpRightIcon className="size-3" aria-hidden="true" /></Link>
          <div className="flex flex-col gap-3">
            <p className="text-xs font-medium tracking-[0.2em] text-muted-foreground uppercase">Apartment search</p>
            <h1 className="max-w-[740px] text-4xl leading-tight font-medium tracking-tight md:text-5xl">Your next home,<br />one search closer.</h1>
            <p className="max-w-[620px] text-base leading-relaxed text-muted-foreground">Start with your requirements. Follow your search as it moves through each reported stage.</p>
          </div>
        </div>
        <div className="grid items-start gap-6 lg:grid-cols-[1.05fr_1fr]">
          <Card className="shadow-Shadow-Elevated backdrop-blur-xl">
            <CardHeader><CardTitle><span className="flex items-center gap-3"><Building2Icon className="size-5" aria-hidden="true" />Your search brief</span></CardTitle><CardDescription>{sampleInput ? 'Development sample input. Backend task processing is simulated.' : 'The requirements submitted with your search.'}</CardDescription></CardHeader>
            <CardContent className="flex flex-col gap-6">
              <p className="text-base leading-relaxed whitespace-pre-wrap">{brief?.requirements ?? 'Your prepared apartment requirements will appear here.'}</p>
              <div className="flex flex-col gap-2"><p className="text-xs font-medium tracking-wider text-muted-foreground uppercase">Search sites</p><p className="text-sm break-words">{brief?.target_sites.join(' · ') ?? 'No sites selected yet'}</p></div>
            </CardContent>
            <CardFooter><SearchControls state={state} canStart={controller.canStart && !!input} canCancel={controller.canCancel}
              onStart={() => { if (input) void controller.start(input) }} onRetry={() => void controller.retryInitiation()} onCancel={() => void controller.cancel()} unavailable={!adapter || !input} /></CardFooter>
          </Card>
          <Card className="shadow-Shadow-Subtle backdrop-blur-xl"><CardContent><SearchProgress state={state} message={message} /></CardContent></Card>
        </div>
      </main>
    </div>
  )
}
