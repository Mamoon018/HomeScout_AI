import { ArrowRightIcon, RotateCcwIcon, SquareIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { TaskFailure, TaskUiState } from '@/features/apartment-search/types/task'

type Props = { state: TaskUiState; canStart: boolean; canCancel: boolean; onStart: () => void; onRetry: () => void; onCancel: () => void; unavailable?: boolean }
const ERRORS: Record<TaskFailure['kind'], string> = {
  network: 'The connection was interrupted. The last confirmed progress is preserved.',
  timeout: 'Confirmation did not arrive in time. The request may still have reached the server.',
  unauthenticated: 'Please sign in again to continue.',
  rejected: 'The search request was rejected. Check your requirements and try again.',
  active_task: 'An existing search is active. Retrieving its current progress.',
  already_ended: 'The search has already ended. Retrieving its final status.',
  not_found: 'This search is no longer available. Its final outcome could not be confirmed.',
  unavailable: 'The service is temporarily unavailable. Your last confirmed progress is preserved.',
  invalid_response: 'The response could not be verified. Your last confirmed progress is preserved.',
  extension_unavailable: 'Search initiation is not available in this environment yet.',
}

/** Controls derive availability from the controller; no local request flags. */
export function SearchControls({ state, canStart, canCancel, onStart, onRetry, onCancel, unavailable }: Props) {
  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="lg" disabled={!canStart} onClick={onStart} className="min-h-11">
          {state.operation === 'starting' ? 'Starting search…' : 'Start Search'}<ArrowRightIcon data-icon="inline-end" />
        </Button>
        <Button variant="outline" size="lg" disabled={!canCancel} onClick={onCancel} className="min-h-11">
          <SquareIcon data-icon="inline-start" />{state.operation === 'cancelling' ? 'Cancelling…' : 'Cancel search'}
        </Button>
        {state.uncertainty === 'initiation' && <Button variant="secondary" size="lg" disabled={state.operation === 'starting'} onClick={onRetry} className="min-h-11"><RotateCcwIcon data-icon="inline-start" />Retry initiation</Button>}
      </div>
      <div role="status" aria-live="polite" aria-atomic="true" className="text-sm text-muted-foreground">
        {state.operation === 'starting' ? 'Starting search. Waiting for confirmation.' : state.operation === 'cancelling' ? 'Cancelling. Waiting for confirmation.' : state.error ? ERRORS[state.error.kind] : state.uncertainty === 'cancellation' ? 'Cancellation is unconfirmed. Progress checks continue; you can retry cancellation.' : unavailable ? 'Search initiation will be available when your requirements and extension connection are ready.' : 'You can cancel an active search at any time.'}
      </div>
      {state.error?.code === 'idempotency_key_reused' && <p className="text-sm text-destructive">This initiation key was already used with different requirements. The request was not replayed.</p>}
    </div>
  )
}
