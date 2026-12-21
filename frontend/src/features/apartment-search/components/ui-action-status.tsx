import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import type { ActionDelivery, UIAction } from '../types/actionProtocol'
import { isBrowserAction } from '../utils/uiAgentSteps'

function describeAction(action: UIAction) {
  switch (action.action) {
    case 'type': return `Type “${action.text}” into element ${action.element_id}.`
    case 'click': return `Click element ${action.element_id}.`
    case 'select': return `Select “${action.value}” in element ${action.element_id}.`
    case 'press': return `Press ${action.key} on element ${action.element_id}.`
    case 'scroll': return `Scroll ${action.element_id == null ? 'the page' : `element ${action.element_id}`} ${action.direction} by ${action.pixels} pixels.`
    case 'navigate': return `Open ${action.url}.`
    case 'back': return 'Return to the previous page.'
    case 'filters_ready': return 'Filter review completed. Discovering listing links.'
    case 'queue_listings': return `Saving ${action.listing_element_ids?.length ?? 0} listing references.`
    case 'queue_complete': return 'Discovery complete. Saving the queue before collecting listings.'
    case 'pause': return `Waiting: ${action.text}`
    case 'stop_stuck': return `Search stopped: ${action.text}`
  }
}

const labels = { sending: 'Sending capture', acknowledged: 'Waiting for the agent decision', executed: 'Action dispatched', failed: 'Action unavailable', uncertain: 'Dispatch could not be confirmed' }
export function UIActionStatus({ delivery, taskEnded = false, terminationReason }: {
  delivery: ActionDelivery | null; taskEnded?: boolean; terminationReason?: string
}) {
  const browserAction = isBrowserAction(delivery?.action)
  const pendingEnded = (taskEnded || delivery?.terminal) && !delivery?.action
  const status = pendingEnded ? 'Task ended — no agent decision received.'
    : !delivery ? 'Waiting for the agent decision'
    : delivery.terminal ? 'Search stopped before completion'
    : delivery.status === 'executed' && delivery.action && !browserAction ? 'Workflow decision processed'
    : labels[delivery.status]
  return <Card>
    <CardHeader><CardTitle>2. Action</CardTitle><CardDescription>The command chosen from the before-action screenshot.</CardDescription></CardHeader>
    <CardContent className="flex flex-col gap-3">
      <p role={delivery?.status === 'failed' || delivery?.status === 'uncertain' ? 'alert' : 'status'}>{status}</p>
      {pendingEnded && terminationReason && <p className="text-muted-foreground">{terminationReason}</p>}
      {delivery?.action && <p>{describeAction(delivery.action)}</p>}
      {delivery?.status === 'executed' && <p className="text-sm text-muted-foreground">{browserAction
        ? 'The browser received the command. See Outcome for verification.'
        : 'This workflow decision does not dispatch a browser action.'}</p>}
      {delivery?.reason && <p className="text-muted-foreground">{delivery.reason}</p>}
    </CardContent>
  </Card>
}
