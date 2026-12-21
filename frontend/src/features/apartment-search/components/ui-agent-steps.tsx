import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem } from '@/components/ui/select'
import { UIActionStatus } from './ui-action-status'
import { isBrowserAction } from '../utils/uiAgentSteps'
import { UIActionOutcome } from './ui-action-outcome'
import type { useUIAgentSteps } from '../hooks/useUIAgentSteps'
import type { TaskState } from '../types/task'
import { taskTerminationReason } from '../utils/taskTermination'

type Props = { trace: ReturnType<typeof useUIAgentSteps>; progress: string | null; error: string | null; taskEnded?: boolean; taskState?: TaskState }

function Screenshot({ id, label, description, image, placeholder }: { id?: string; label: string; description: string; image?: string; placeholder: string }) {
  return <Card>
    <CardHeader><CardTitle>{label}</CardTitle><CardDescription>{description}</CardDescription></CardHeader>
    <CardContent>
      {image ? <a href={image} target="_blank" rel="noreferrer" aria-label={`Open ${label.toLowerCase()} screenshot`}>
        <img src={image} alt={`${label} screenshot ${id}`} className="max-h-80 w-full rounded-lg object-contain" />
      </a> : <p className="text-sm text-muted-foreground">{placeholder}</p>}
    </CardContent>
  </Card>
}

/** One turn at a time keeps the workflow readable without a growing screenshot column. */
export function UIAgentSteps({ trace, progress, error, taskEnded = false, taskState }: Props) {
  const { steps, step, index, afterStep, assessment, images } = trace
  const backendReason = taskTerminationReason(taskState)
  const ended = !!backendReason || taskEnded || !!step?.delivery?.terminal || !!step?.termination?.terminal || step?.delivery?.action?.action === 'stop_stuck'
  const terminationReason = backendReason ?? step?.termination?.reason ?? (step?.delivery?.terminal ? step.delivery.reason : undefined) ?? (ended ? progress ?? 'Task ended.' : undefined)
  const browserAction = isBrowserAction(step?.delivery?.action)
  const afterPlaceholder = afterStep
    ? afterStep.capture?.error ?? 'The after-action screenshot preview is unavailable.'
    : step?.delivery?.action && !browserAction ? 'This workflow decision does not change the page.'
    : ended ? 'No after-action screenshot is available for this step.'
    : 'Waiting for an after-action screenshot.'
  return <Card>
    <CardHeader><CardTitle>UI agent steps</CardTitle><CardDescription>Before this action → Action dispatched → After this action → Outcome</CardDescription></CardHeader>
    <CardContent className="flex flex-col gap-5">
      {(ended ? terminationReason : progress) && <p role="status" className="text-sm text-muted-foreground">{ended ? terminationReason : progress}</p>}
      {error && <p role="alert">{error}</p>}
      {trace.storageError && <p role="status" className="text-sm text-muted-foreground">{trace.storageError}</p>}
      {!step ? <p className="text-sm text-muted-foreground">{ended ? 'Task ended before the first website capture was received.' : 'Waiting for the first website capture.'}</p> : <>
        <nav aria-label="UI agent step navigation" className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" disabled={index <= 0} onClick={() => trace.select(steps[index - 1].ss_id)}>Previous</Button>
          <Select value={step.ss_id} onValueChange={value => trace.select(value)}>
            <SelectTrigger aria-label="Select UI agent step" size="sm"><SelectValue>Step {index + 1} of {steps.length}</SelectValue></SelectTrigger>
            <SelectContent><SelectGroup>{steps.map((item, position) => <SelectItem key={item.ss_id} value={item.ss_id}>Step {position + 1} of {steps.length}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
          <Button variant="outline" size="sm" disabled={index >= steps.length - 1} onClick={() => trace.select(steps[index + 1].ss_id)}>Next</Button>
          <Button variant={trace.following ? 'secondary' : 'outline'} size="sm" onClick={() => trace.select(null)}>{trace.following ? 'Following latest' : 'Follow latest'}</Button>
        </nav>
        <div className="grid items-start gap-4 md:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <Screenshot id={step.ss_id} label="1. Before this action" description="Website state used to choose this action."
              image={images[step.ss_id]} placeholder={step.capture?.error ?? 'The before-action screenshot preview is unavailable.'} />
            <UIActionStatus delivery={step.delivery ?? null} taskEnded={ended} terminationReason={terminationReason} />
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <Screenshot id={afterStep?.ss_id} label="3. After this action" description="Website state captured after this action."
              image={afterStep ? images[afterStep.ss_id] : undefined} placeholder={afterPlaceholder} />
            <UIActionOutcome delivery={step.delivery} assessment={assessment} taskEnded={ended} />
          </div>
        </div>
        {!step.delivery?.action && <p role="status" className="text-sm text-muted-foreground">{ended ? 'Task ended before an agent decision was received for this screenshot.' : step.capture?.error ?? (step.delivery?.status === 'acknowledged' ? 'Screenshot saved. Waiting for the UI agent decision.' : 'Preparing this screenshot for the UI agent.')}</p>}
        <details className="text-xs text-muted-foreground"><summary>Capture references</summary>
          <p className="mt-2 break-all">Before: {step.ss_id}</p>
          {afterStep && <p className="break-all">After: {afterStep.ss_id}</p>}
          <p>{step.capture?.compact_element_map_file}</p>
        </details>
      </>}
    </CardContent>
  </Card>
}
