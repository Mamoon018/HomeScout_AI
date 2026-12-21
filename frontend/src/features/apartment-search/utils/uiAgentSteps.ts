import type { UIAgentStep, UIAgentTrace, StepEvent } from '../types/uiAgentStep'
import type { UIAction } from '../types/actionProtocol'

export function isBrowserAction(action?: UIAction) {
  return !!action && ['type', 'click', 'select', 'press', 'scroll', 'navigate', 'back'].includes(action.action)
}

/** Use explicit capture references, never arrival order, to attribute an action's result. */
export function getUIAgentStepResult(steps: UIAgentStep[], step?: UIAgentStep) {
  const candidates = step ? steps.filter(candidate => candidate.task_id === step.task_id && candidate.ss_id !== step.ss_id) : []
  const assessed = candidates.find(candidate => candidate.delivery?.action?.assessment?.previous_ss_id === step?.ss_id)
  // Older decisions may have a comparison pair but no assessment. It can identify
  // an after image, but cannot establish whether the selected action succeeded.
  const compared = candidates.find(candidate => {
    const action = candidate.delivery?.action
    return !action?.assessment && action?.input_ss_ids?.length === 2
      && action.input_ss_ids[0] === step?.ss_id && action.input_ss_ids[1] === candidate.ss_id
  })
  return { afterStep: assessed ?? compared, assessment: assessed?.delivery?.action?.assessment ?? undefined }
}

/** Correlate by task/screenshot identity even when a result arrives before its capture. */
export function updateUIAgentSteps(state: UIAgentTrace, event: StepEvent): UIAgentTrace {
  const identity = event.type === 'capture' ? event.record : event.delivery
  const steps = state.task_id === identity.task_id ? [...state.steps] : []
  const index = steps.findIndex(step => step.ss_id === identity.ss_id)
  // Workflow save notifications have no model action and must not invent screenshot turns.
  if (event.type === 'action' && !event.delivery.action && !['sending', 'acknowledged'].includes(event.delivery.status) && index < 0) return state
  const previous = index < 0 ? { task_id: identity.task_id, ss_id: identity.ss_id } : steps[index]
  let step: UIAgentStep
  if (event.type === 'capture') {
    const { annotated_screenshot: image, ...capture } = event.record
    void image
    step = { ...previous, capture }
  } else {
    const incoming = event.delivery
    // ACKs and task-stop notifications cannot rewrite an action's execution receipt.
    const settled = previous.delivery?.action && !incoming.action
    step = settled ? incoming.terminal ? { ...previous, termination: incoming } : previous
      : { ...previous, delivery: { ...incoming, action: incoming.action ?? previous.delivery?.action } }
  }
  if (index < 0) steps.push(step)
  else steps[index] = step
  return { task_id: identity.task_id, steps }
}
