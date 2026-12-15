import { ArrowUpRightIcon, Building2Icon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { OliveSiteHeader } from '@/components/olive-site-header'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel, FieldSet, FieldLegend } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { SearchControls } from '@/features/apartment-search/components/search-controls'
import { SearchProgress } from '@/features/apartment-search/components/search-progress'
import { useApartmentSearch } from '@/features/apartment-search/hooks/useApartmentSearch'
import { UIActionStatus } from '@/features/apartment-search/components/ui-action-status'
import { useStageMessage } from '@/features/apartment-search/hooks/useStageMessage'
import { inputSchema, isTerminal, type ExtensionInitiationAdapter, type TaskInputSnapshot } from '@/features/apartment-search/types/task'
import { useUnauthenticatedRedirect } from '@/features/auth/hooks/useUnauthenticatedRedirect'
import { useDocumentClasses } from '@/lib/useDocumentClasses'

export type ApartmentSearchPageProps = { adapter?: ExtensionInitiationAdapter; input?: TaskInputSnapshot; sampleInput?: boolean }
const THEME = ['theme-olive']

/** Existing initiation page also owns the brief sent with the task-ID receipt. */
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
  const [requirements, setRequirements] = useState(input?.requirements ?? '')
  const [selectedSite, setSelectedSite] = useState('https://www.apartments.com/')
  const locked = state.operation === 'starting' || state.uncertainty === 'initiation' || (!!state.task && !isTerminal(state.task.state))
  const draft: TaskInputSnapshot = { version: 1, requirements, target_sites: [selectedSite] }
  const valid = inputSchema.safeParse(draft).success && !!selectedSite
  const capture = controller.capture
  const occurrence = state.occurrences.at(-1)
  const message = useStageMessage({ taskId: state.task?.task_id ?? null, occurrence: occurrence?.key ?? null, stage: occurrence?.stage ?? null, eligible: controller.rotationEligible })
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
            <CardHeader><CardTitle><span className="flex items-center gap-3"><Building2Icon className="size-5" aria-hidden="true" />Your search brief</span></CardTitle><CardDescription>{sampleInput ? 'Development sample requirements. Edit before starting.' : 'Choose a website and describe the apartment you need.'}</CardDescription></CardHeader>
            <CardContent className="flex flex-col gap-6">
              <FieldGroup>
                <FieldSet disabled={locked}><FieldLegend>Target website</FieldLegend>
                  <Field orientation="horizontal"><input id="apartments-site" type="radio" name="target-site" value="https://www.apartments.com/" checked={selectedSite === 'https://www.apartments.com/'} onChange={event => setSelectedSite(event.target.value)} /><FieldLabel htmlFor="apartments-site">Apartments.com</FieldLabel></Field>
                </FieldSet>
                <Field><FieldLabel htmlFor="apartment-requirements">Your requirements</FieldLabel>
                  <Textarea id="apartment-requirements" rows={6} readOnly={locked} value={locked ? (state.intent?.input.requirements ?? requirements) : requirements} onChange={event => setRequirements(event.target.value)} placeholder="Describe your location, budget, rooms, and other needs" />
                </Field>
              </FieldGroup>
            </CardContent>
            <CardFooter><SearchControls state={state} canStart={controller.canStart && valid} canCancel={controller.canCancel}
              onStart={() => { if (valid) void controller.start(draft) }} onRetry={() => void controller.retryInitiation()} onCancel={() => void controller.cancel()} unavailable={!adapter || !valid} /></CardFooter>
          </Card>
          <Card className="shadow-Shadow-Subtle backdrop-blur-xl"><CardContent><SearchProgress state={state} message={message} /></CardContent></Card>
        </div>
        <UIActionStatus delivery={controller.uiAction} />
        {state.task && adapter?.subscribeCapture && <Card>
          <CardHeader><CardTitle>Target website capture</CardTitle><CardDescription>The extension opens your selected website in a background tab.</CardDescription></CardHeader>
          <CardContent className="flex flex-col gap-4">
            <dl className="grid gap-2 sm:grid-cols-2">
              <div><dt>Task-ID</dt><dd className="break-all">{state.task.task_id}</dd></div>
              <div><dt>SS-ID</dt><dd className="break-all">{capture?.ss_id ?? 'Pending'}</dd></div>
              <div><dt>Status</dt><dd role="status">{capture?.status ?? 'Waiting for receipt'}</dd></div>
              <div><dt>Target site</dt><dd>{capture?.target_site ?? state.intent?.input.target_sites[0]}</dd></div>
              <div><dt>Compact element map file</dt><dd className="break-all">{capture?.compact_element_map_file ?? 'Pending'}</dd></div>
            </dl>
            {capture?.error && <p role="alert">{capture.error}</p>}
            {controller.captureError && <p role="alert">{controller.captureError}</p>}
            {capture?.annotated_screenshot && <img src={capture.annotated_screenshot} alt="Annotated target website with numbered interactive elements" className="w-full rounded-lg" />}
          </CardContent>
        </Card>}
      </main>
    </div>
  )
}
