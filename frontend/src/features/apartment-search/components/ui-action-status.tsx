import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import type { ActionDelivery } from '../types/actionProtocol'

const labels = { sending: 'Sending capture', acknowledged: 'Capture saved. Waiting for action.', executed: 'Action executed', failed: 'Action unavailable', uncertain: 'Execution could not be confirmed' }
export function UIActionStatus({ delivery }: { delivery: ActionDelivery | null }) {
  if (!delivery) return null
  return <Card>
    <CardHeader><CardTitle>Website action</CardTitle><CardDescription>This action is a demonstration. Search results are reported separately.</CardDescription></CardHeader>
    <CardContent className="flex flex-col gap-3">
      <p role={delivery.status === 'failed' || delivery.status === 'uncertain' ? 'alert' : 'status'}>{labels[delivery.status]}</p>
      {delivery.action && <p>Type “{delivery.action.text}” into element {delivery.action.element_id}.</p>}
      {delivery.reason && <p className="text-muted-foreground">{delivery.reason}</p>}
    </CardContent>
  </Card>
}
