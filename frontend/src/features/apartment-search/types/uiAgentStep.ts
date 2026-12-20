import type { ActionDelivery } from './actionProtocol'
import type { CaptureRecord } from './extensionProtocol'

/** Metadata stays in React state; image bytes live in the screenshot cache. */
export type UIAgentStep = {
  task_id: string
  ss_id: string
  capture?: Omit<CaptureRecord, 'annotated_screenshot'>
  delivery?: ActionDelivery
  /** Task termination is separate from the selected action's execution receipt. */
  termination?: ActionDelivery
}
export type UIAgentTrace = { task_id: string | null; steps: UIAgentStep[] }
export type StepEvent = { type: 'capture'; record: CaptureRecord } | { type: 'action'; delivery: ActionDelivery }
