import { useCallback, useEffect, useRef, useState } from 'react'
import type { CaptureRecord } from '../types/extensionProtocol'
import type { ActionDelivery } from '../types/actionProtocol'
import type { UIAgentTrace, StepEvent } from '../types/uiAgentStep'
import { getUIAgentStepResult, updateUIAgentSteps } from '../utils/uiAgentSteps'
import { uiAgentScreenshotStore } from '../utils/uiAgentScreenshotStore'

/** Own trace state, selection, and the before/after images of the selected action. */
export function useUIAgentSteps(taskId: string | null) {
  const [trace, setTrace] = useState<UIAgentTrace>({ task_id: null, steps: [] })
  const current = useRef(trace)
  const recent = useRef(new Map<string, string>())
  const [selected, setSelected] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [images, setImages] = useState<Record<string, string>>({})
  const [storageError, setStorageError] = useState<string | null>(null)
  const record = useCallback((event: StepEvent) => {
    current.current = updateUIAgentSteps(current.current, event)
    setTrace(current.current)
    if (event.type === 'capture' && event.record.annotated_screenshot) {
      const { task_id, ss_id, annotated_screenshot } = event.record
      recent.current.set(`${task_id}:${ss_id}`, annotated_screenshot)
      while (recent.current.size > 3) recent.current.delete(recent.current.keys().next().value!)
      setRevision(value => value + 1)
      void uiAgentScreenshotStore.put(task_id, ss_id, annotated_screenshot).then(() => setRevision(value => value + 1)).catch(() => {
        setStorageError('Older screenshot previews could not be saved in this browser. Recent previews remain available.')
        console.warn('apartment.ui_trace_storage_unavailable', { task_id, ss_id })
      })
    }
  }, [])
  const recordCapture = useCallback((capture: CaptureRecord) => record({ type: 'capture', record: capture }), [record])
  const recordAction = useCallback((delivery: ActionDelivery) => record({ type: 'action', delivery }), [record])
  const steps = trace.task_id === taskId ? trace.steps : []
  const selectedIndex = selected ? steps.findIndex(step => step.ss_id === selected) : -1
  const index = selectedIndex < 0 ? steps.length - 1 : selectedIndex
  const step = steps[index]
  const inputIds = step?.delivery?.action?.input_ss_ids ?? (step ? [step.ss_id] : [])
  const { afterStep, assessment } = getUIAgentStepResult(steps, step)
  const imageKey = [step?.ss_id, afterStep?.ss_id].filter(Boolean).join(',')
  useEffect(() => {
    let active = true
    const ids = imageKey ? imageKey.split(',') : []
    const immediate = Object.fromEntries(ids.flatMap(id => {
      const image = recent.current.get(`${taskId}:${id}`)
      return image ? [[id, image]] : []
    }))
    // Keyed lookup prevents a previous turn's image appearing under the selected ID.
    setImages(immediate)
    if (taskId) void Promise.all(ids.map(async id => [id, immediate[id] ?? await uiAgentScreenshotStore.get(taskId, id).catch(() => undefined)] as const))
      .then(entries => { if (active) setImages(Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => typeof entry[1] === 'string'))) })
    return () => { active = false }
  }, [taskId, imageKey, revision])
  return { steps, index, step, inputIds, afterStep, assessment, images, storageError, following: selectedIndex < 0, select: setSelected, recordCapture, recordAction }
}
