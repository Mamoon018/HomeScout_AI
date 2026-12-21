import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import type { ActionDelivery, UIAction } from '../types/actionProtocol'

type Props = {
  delivery?: ActionDelivery
  assessment?: NonNullable<UIAction['assessment']>
  taskEnded: boolean
}

const assessmentLabels = { progress: 'Progress observed', no_progress: 'No progress observed', uncertain: 'Outcome uncertain' }
const workflowLabels = {
  pause: 'Paused', stop_stuck: 'Search stopped', filters_ready: 'Filter review completed',
  queue_complete: 'Final queue save requested',
}

export function UIActionOutcome({ delivery, assessment, taskEnded }: Props) {
  const action = delivery?.action
  let title = taskEnded ? 'Not verified' : 'Awaiting verification'
  let reason = taskEnded
    ? 'The task ended before a verification result was received for this action.'
    : 'The next observation will verify whether this action achieved its intended result.'
  if (assessment) {
    title = assessmentLabels[assessment.status]
    reason = assessment.reason
  } else if (delivery?.status === 'failed' && (!taskEnded || action)) {
    title = 'Action unavailable'
    reason = delivery.reason ?? 'The action could not be executed. Its intended result has not been verified.'
  } else if (delivery?.status === 'uncertain' && (!taskEnded || action)) {
    title = 'Execution uncertain'
    reason = delivery.reason ?? 'Execution could not be confirmed. A later observation is needed to verify the result.'
  } else if (delivery?.status === 'executed' && action && action.action in workflowLabels) {
    title = workflowLabels[action.action as keyof typeof workflowLabels]
    reason = action.text ?? (action.action === 'filters_ready'
      ? 'The agent handed off to listing discovery. This does not confirm queue persistence or collection.'
      : 'The controller handles persistence and collection. This decision does not confirm that the queue was saved.')
  }
  return <Card>
    <CardHeader><CardTitle>4. Outcome</CardTitle><CardDescription>Assessment of this action from the next observation.</CardDescription></CardHeader>
    <CardContent className="flex flex-col gap-2">
      <p role="status">{title}</p>
      <p className="text-sm text-muted-foreground">{reason}</p>
    </CardContent>
  </Card>
}
