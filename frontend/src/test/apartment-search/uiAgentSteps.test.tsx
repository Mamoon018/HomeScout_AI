import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { useUIAgentSteps } from '@/features/apartment-search/hooks/useUIAgentSteps'
import { UIAgentSteps } from '@/features/apartment-search/components/ui-agent-steps'
import { getUIAgentStepResult, updateUIAgentSteps } from '@/features/apartment-search/utils/uiAgentSteps'
import type { ActionDelivery } from '@/features/apartment-search/types/actionProtocol'
import type { CaptureRecord } from '@/features/apartment-search/types/extensionProtocol'

const cache = vi.hoisted(() => new Map<string, string>())
vi.mock('@/features/apartment-search/utils/uiAgentScreenshotStore', () => ({ uiAgentScreenshotStore: {
  put: vi.fn(async (task: string, id: string, image: string) => { cache.set(`${task}:${id}`, image) }),
  get: vi.fn(async (task: string, id: string) => cache.get(`${task}:${id}`)),
} }))
const task_id = '22345678-1234-4234-8234-123456789012', key = '12345678-1234-4234-8234-123456789012'
const first = '32345678-1234-4234-8234-123456789012', second = '42345678-1234-4234-8234-123456789012'
const third = '52345678-1234-4234-8234-123456789012'
const capture = (ss_id: string): CaptureRecord => ({ task_id, ss_id, status: 'completed', target_site: 'https://www.apartments.com/',
  compact_element_map_file: `${ss_id}.json`, annotated_screenshot: `data:image/png;base64,${btoa(ss_id)}` })
const action = (ss_id: string, ids: string[]): ActionDelivery => ({ protocol_version: 1, kind: 'ui_action', key, task_id, ss_id, status: 'executed',
  action: { type: 'action', task_id, ss_id, action: 'click', element_id: ss_id === first ? 12 : 18, input_ss_ids: ids,
    assessment: ids.length === 2 ? { previous_ss_id: ids[0], status: 'progress', reason: `Observed the effect of ${ids[0]}` } : null } })
beforeEach(() => cache.clear())

it.each(['stalled', 'cancelled', 'failed', 'completed'] as const)('ends pending decisions when backend polling reports %s', async state => {
  const { result } = renderHook(() => useUIAgentSteps(task_id))
  await act(async () => result.current.recordCapture(capture(first)))
  const view = render(<UIAgentSteps trace={result.current} progress="Applying filters" error={null} />)
  expect(screen.getByText('Waiting for the agent decision')).toBeInTheDocument()
  view.rerender(<UIAgentSteps trace={result.current} progress="Applying filters" error={null} taskState={state} />)
  expect(screen.getByText('Task ended — no agent decision received.')).toBeInTheDocument()
  expect(screen.getByText('Not verified')).toBeInTheDocument()
  expect(screen.queryByText(/Waiting for|Preparing this screenshot|Applying filters/)).not.toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('img')).toBeInTheDocument())
})

it('ends an empty capture view without inventing an agent step', () => {
  const { result } = renderHook(() => useUIAgentSteps(task_id))
  render(<UIAgentSteps trace={result.current} progress={null} error={null} taskState="cancelled" />)
  expect(screen.getByText('Task ended before the first website capture was received.')).toBeInTheDocument()
  expect(screen.queryByText(/Waiting for/)).toBeNull()
  expect(screen.queryByRole('navigation', { name: 'UI agent step navigation' })).toBeNull()
})

it('marks missing verification as unverified when only extension termination arrives', async () => {
  const { result } = renderHook(() => useUIAgentSteps(task_id))
  await act(async () => {
    result.current.recordCapture(capture(first))
    result.current.recordAction({ protocol_version: 1, kind: 'ui_action', key, task_id, ss_id: first, status: 'failed', terminal: true, reason: 'Backend task stalled' })
  })
  render(<UIAgentSteps trace={result.current} progress="Applying filters" error={null} />)
  expect(screen.getByText('Task ended — no agent decision received.')).toBeInTheDocument()
  expect(screen.getByText('Not verified')).toBeInTheDocument()
  expect(screen.queryByText('Action unavailable')).toBeNull()
  expect(screen.queryByText(/Waiting for|Preparing this screenshot/)).toBeNull()
})

it('shows the selected action with its own before/after pair and following assessment', async () => {
  const { result } = renderHook(() => useUIAgentSteps(task_id))
  await act(async () => { result.current.recordCapture(capture(first)); result.current.recordAction(action(first, [first])) })
  await act(async () => { result.current.recordCapture(capture(second)); result.current.recordAction(action(second, [first, second])) })
  const view = render(<UIAgentSteps trace={result.current} progress="Applying filters" error={null} />)
  await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(1))
  // Latest step has no later observation yet. Its own assessment belongs to step 1.
  expect(screen.getByAltText(`1. Before this action screenshot ${second}`)).toHaveAttribute('src', capture(second).annotated_screenshot)
  expect(screen.getByText('Click element 18.')).toBeInTheDocument()
  expect(screen.getByText('Awaiting verification')).toBeInTheDocument()
  expect(screen.queryByText(`Observed the effect of ${first}`)).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
  await waitFor(() => expect(result.current.step?.ss_id).toBe(first))
  await waitFor(() => expect(result.current.images[first]).toBeDefined())
  view.rerender(<UIAgentSteps trace={result.current} progress={null} error={null} />)
  expect(screen.getAllByRole('img')).toHaveLength(2)
  expect(screen.getByAltText(`1. Before this action screenshot ${first}`)).toHaveAttribute('src', capture(first).annotated_screenshot)
  expect(screen.getByAltText(`3. After this action screenshot ${second}`)).toHaveAttribute('src', capture(second).annotated_screenshot)
  expect(screen.getByText('Click element 12.')).toBeInTheDocument()
  expect(screen.getByText('Action dispatched')).toBeInTheDocument()
  expect(screen.getByText('Progress observed')).toBeInTheDocument()
  expect(screen.getByText(`Observed the effect of ${first}`)).toBeInTheDocument()
  expect(screen.queryByText(/Previous action:/)).not.toBeInTheDocument()

  await act(async () => { result.current.recordCapture(capture(third)); result.current.recordAction(action(third, [second, third])) })
  expect(result.current.step?.ss_id).toBe(first)
  act(() => result.current.select(null))
  expect(result.current.step?.ss_id).toBe(third)
})

it('keeps the correct before/after pair when backend screenshot context was lost', async () => {
  const { result } = renderHook(() => useUIAgentSteps(task_id))
  const next = action(second, [second])
  next.action!.assessment = { previous_ss_id: first, status: 'no_progress', reason: 'Apply closed the popup but rent remained €554.' }
  await act(async () => {
    result.current.recordCapture(capture(first)); result.current.recordAction(action(first, [first]))
    result.current.recordCapture(capture(second)); result.current.recordAction(next)
    result.current.select(first)
  })
  await waitFor(() => expect(result.current.images[second]).toBeDefined())
  render(<UIAgentSteps trace={result.current} progress={null} error={null} />)
  expect(result.current.afterStep?.ss_id).toBe(second)
  expect(screen.getByText('No progress observed')).toBeInTheDocument()
  expect(screen.getByText('Apply closed the popup but rent remained €554.')).toBeInTheDocument()
  expect(screen.getAllByRole('img')).toHaveLength(2)
})

it('shows the Apply click with its result, not the earlier assessment that rent was typed', async () => {
  const { result } = renderHook(() => useUIAgentSteps(task_id))
  const typed = action(first, [first])
  typed.action = { type: 'action', task_id, ss_id: first, action: 'type', element_id: 23, text: '700' }
  const apply = action(second, [first, second])
  apply.action!.element_id = 25
  apply.action!.assessment!.reason = 'The rent field now reads €700; applying it is the next step.'
  const recovery = action(third, [second, third])
  recovery.action!.assessment = { previous_ss_id: second, status: 'no_progress', reason: 'The popup closed but the toolbar still shows €554.' }
  await act(async () => {
    result.current.recordCapture(capture(first)); result.current.recordAction(typed)
    result.current.recordCapture(capture(second)); result.current.recordAction(apply)
    result.current.recordCapture(capture(third)); result.current.recordAction(recovery)
    result.current.select(second)
  })
  await waitFor(() => expect(result.current.images[third]).toBeDefined())
  render(<UIAgentSteps trace={result.current} progress={null} error={null} />)
  expect(screen.getByAltText(`1. Before this action screenshot ${second}`)).toBeInTheDocument()
  expect(screen.getByAltText(`3. After this action screenshot ${third}`)).toBeInTheDocument()
  expect(screen.getByText('Click element 25.')).toBeInTheDocument()
  expect(screen.getByText('No progress observed')).toBeInTheDocument()
  expect(screen.getByText('The popup closed but the toolbar still shows €554.')).toBeInTheDocument()
  expect(screen.queryByText('The rent field now reads €700; applying it is the next step.')).not.toBeInTheDocument()
})

it('does not present a dispatched final action as verified when the task ends without another observation', async () => {
  const { result } = renderHook(() => useUIAgentSteps(task_id))
  await act(async () => { result.current.recordCapture(capture(first)); result.current.recordAction(action(first, [first])) })
  await waitFor(() => expect(result.current.images[first]).toBeDefined())
  render(<UIAgentSteps trace={result.current} progress={null} error={null} taskEnded />)
  expect(screen.getByText('Action dispatched')).toBeInTheDocument()
  expect(screen.getByText('Not verified')).toBeInTheDocument()
  expect(screen.getByText('No after-action screenshot is available for this step.')).toBeInTheDocument()
  expect(screen.getAllByRole('img')).toHaveLength(1)
})

it('keeps dispatch and task termination separate when a stop notification arrives after the click', async () => {
  const { result } = renderHook(() => useUIAgentSteps(task_id))
  await act(async () => {
    result.current.recordCapture(capture(first)); result.current.recordAction(action(first, [first]))
    result.current.recordAction({ ...action(first, [first]), status: 'failed', action: undefined, terminal: true, reason: 'TASK_FAILED' })
  })
  render(<UIAgentSteps trace={result.current} progress="Task failed" error={null} />)
  expect(screen.getByText('Action dispatched')).toBeInTheDocument()
  expect(screen.getByText('Click element 12.')).toBeInTheDocument()
  expect(screen.getByText('Not verified')).toBeInTheDocument()
  expect(screen.getByText('No after-action screenshot is available for this step.')).toBeInTheDocument()
})

it('shows workflow decisions without claiming a click was dispatched or waiting for a page change', async () => {
  const { result } = renderHook(() => useUIAgentSteps(task_id))
  const stopped = action(first, [first])
  stopped.action = { type: 'action', task_id, ss_id: first, action: 'stop_stuck', text: 'Price could not be applied.' }
  await act(async () => { result.current.recordCapture(capture(first)); result.current.recordAction(stopped) })
  render(<UIAgentSteps trace={result.current} progress={null} error={null} />)
  expect(screen.getByText('Workflow decision processed')).toBeInTheDocument()
  expect(screen.getByText('This workflow decision does not change the page.')).toBeInTheDocument()
  expect(screen.getByText('Search stopped')).toBeInTheDocument()
  expect(screen.queryByText('Action dispatched')).not.toBeInTheDocument()
})

it('correlates out-of-order receipts without mistaking another step or task for the result', () => {
  const before = { task_id, ss_id: first, capture: capture(first), delivery: action(first, [first]) }
  const after = { task_id, ss_id: second, capture: capture(second), delivery: action(second, [first, second]) }
  const unrelated = { task_id, ss_id: third, capture: capture(third), delivery: action(third, [third]) }
  // Delivery order is irrelevant: the following assessment names the selected action.
  expect(getUIAgentStepResult([after, unrelated, before], before).afterStep?.ss_id).toBe(second)
  expect(getUIAgentStepResult([before, unrelated], before).afterStep).toBeUndefined()
  expect(getUIAgentStepResult([before, { ...after, task_id: 'another-task' }], before).afterStep).toBeUndefined()
  // Even a comparison pair must not override a contradictory assessment.
  const mismatched = action(second, [first, second])
  mismatched.action!.assessment!.previous_ss_id = third
  expect(getUIAgentStepResult([before, { ...after, delivery: mismatched }], before).afterStep).toBeUndefined()
})

it('can show an explicitly linked legacy after image without inventing verification', () => {
  const before = { task_id, ss_id: first, delivery: action(first, [first]) }
  const next = action(second, [first, second])
  next.action!.assessment = null
  const result = getUIAgentStepResult([before, { task_id, ss_id: second, delivery: next }], before)
  expect(result.afterStep?.ss_id).toBe(second)
  expect(result.assessment).toBeUndefined()
})

it('correlates out-of-order results, ignores duplicate turns and preserves decisions after late ACKs', () => {
  let state = updateUIAgentSteps({ task_id: null, steps: [] }, { type: 'action', delivery: action(first, [first]) })
  state = updateUIAgentSteps(state, { type: 'capture', record: capture(first) })
  state = updateUIAgentSteps(state, { type: 'capture', record: capture(first) })
  state = updateUIAgentSteps(state, { type: 'action', delivery: { ...action(first, [first]), status: 'acknowledged', action: undefined } })
  expect(state.steps).toHaveLength(1)
  expect(state.steps[0].delivery?.status).toBe('executed')
  expect(state.steps[0].capture).not.toHaveProperty('annotated_screenshot')
  expect(state.steps[0].delivery?.action?.element_id).toBe(12)
  const saved = updateUIAgentSteps(state, { type: 'action', delivery: { ...action(second, [second]), action: undefined, reason: 'Collected data saved' } })
  expect(saved).toEqual(state)
  const ended = updateUIAgentSteps(state, { type: 'action', delivery: { ...action(first, [first]), status: 'failed', action: undefined, terminal: true, reason: 'TASK_FAILED' } })
  expect(ended.steps[0].delivery?.status).toBe('executed')
  expect(ended.steps[0].termination?.reason).toBe('TASK_FAILED')
})
