import { CheckIcon, CircleIcon, PauseIcon, SquareIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { TaskUiState } from '@/features/apartment-search/types/task'

type Props = { state: TaskUiState; message: string }
const TERMINAL_COPY: Record<string, string> = { completed: 'Search completed', cancelled: 'Search cancelled', failed: 'Search failed', stalled: 'Search stalled' }

/** Ordered occurrences describe observed progress, not reconstructed execution history. */
export function SearchProgress({ state, message }: Props) {
  const task = state.task
  const headline = task ? TERMINAL_COPY[task.state] ?? (task.state === 'waiting_for_user' ? 'Waiting for you' : 'Search in progress') : state.error ? 'Search start needs attention' : 'Ready when you are'
  return (
    <section aria-labelledby="apartment-progress-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className="text-xs font-medium tracking-widest text-muted-foreground uppercase">Search progress</p>
        <h2 id="apartment-progress-heading" className="text-2xl font-medium tracking-tight">{headline}</h2>
        <p role="status" aria-live="polite" aria-atomic="true" className="text-sm text-muted-foreground">
          {task ? `${headline}. ${task.stage ?? 'Waiting for the first reported stage.'}` : state.error ? 'Search start is unconfirmed. Check the message under your search brief.' : 'Start a search to follow its current stage here.'}
        </p>
      </div>
      {state.updatesUnavailable && <p role="status" className="text-sm text-muted-foreground">Updates temporarily unavailable</p>}
      {state.occurrences.length > 0 && <ol aria-label="Observed search stages" className="flex max-h-64 flex-col gap-0 overflow-y-auto">
        {state.occurrences.map((entry, index) => {
          const Icon = entry.status === 'completed' ? CheckIcon : entry.status === 'stopped' ? SquareIcon : entry.status === 'interrupted' ? PauseIcon : CircleIcon
          return <li key={entry.key} className="relative flex gap-4 pb-7 last:pb-0" aria-current={entry.status === 'current' ? 'step' : undefined}>
            {index < state.occurrences.length - 1 && <span aria-hidden="true" className="absolute top-9 bottom-0 left-[17px] w-px bg-border" />}
            <span aria-hidden="true" className={cn('relative flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background', entry.status === 'completed' && 'text-Status-Success')}><Icon className="size-4" /></span>
            <div className="flex min-w-0 flex-col gap-1 pt-1">
              <span className="text-sm font-medium break-words">{entry.stage}</span>
              <span className="text-xs text-muted-foreground">{entry.status === 'current' ? 'In progress' : entry.status === 'completed' ? 'Completed' : entry.status === 'stopped' ? 'Stopped' : 'Interrupted'}</span>
              {entry.status === 'current' && <p className="mt-2 text-sm text-muted-foreground" aria-live="off">{message}</p>}
            </div>
          </li>
        })}
      </ol>}
      {!task && <p className="border-t border-border pt-5 text-sm leading-relaxed text-muted-foreground">Each reported stage appears here as your search moves forward.</p>}
    </section>
  )
}
