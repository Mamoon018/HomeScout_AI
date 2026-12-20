import { annotatedScreenshot, annotationContext } from './annotatedScreenshot'
import type { ProbeResult } from './backgroundProbe'
import type { ListingDomSnapshot, ListingAccessibilityTree } from './listingProbe'

export const FEEDBACK_WAIT_MS = 60_000
export type FeedbackAction =
  | { action: 'type' | 'select'; element_id: number; value: string }
  | { action: 'click'; element_id: number }
  | { action: 'press'; element_id: number; key: string }
  | { action: 'scroll'; element_id?: number; direction: 'up' | 'down'; pixels: number }
export type FeedbackTarget = { tabId: number; label: string; captureId: string }
export type FeedbackSession = { id: string; expiresAt: number; targets: FeedbackTarget[] }
type StoredSession = FeedbackSession & { owner: string; busy?: boolean }
export type FeedbackObservation = Awaited<ReturnType<typeof annotatedScreenshot>> & {
  readableText?: string; domSnapshot?: ListingDomSnapshot; accessibilityTree?: ListingAccessibilityTree;
  capturedAt: string; artifactErrors: Record<string, string>;
}
export type FeedbackReply = { ok: boolean; error?: string; session?: FeedbackSession; observation?: FeedbackObservation; actionCompleted?: boolean }
const prefix = 'background-probe:feedback:'
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

export function parseFeedback(raw: unknown): FeedbackAction {
  const value = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Feedback must be one JSON object.')
  const action = value as Record<string, unknown>
  const id = action.element_id
  if (!['type', 'click', 'select', 'press', 'scroll'].includes(String(action.action))) throw new Error('Supported actions: type, click, select, press, scroll.')
  if ((action.action !== 'scroll' || id !== undefined) && (!Number.isSafeInteger(id) || Number(id) < 0)) throw new Error('element_id must be a non-negative integer from the selected screenshot.')
  const keys = action.action === 'scroll' ? ['action', 'element_id', 'direction', 'pixels'] : action.action === 'press' ? ['action', 'element_id', 'key'] : ['type', 'select'].includes(String(action.action)) ? ['action', 'element_id', 'value'] : ['action', 'element_id']
  if (Object.keys(action).some(key => !keys.includes(key))) throw new Error('Feedback contains unsupported fields.')
  if (['type', 'select'].includes(String(action.action)) && (typeof action.value !== 'string' || action.value.length > 10_000)) throw new Error('value must be a string of at most 10,000 characters.')
  if (action.action === 'press' && !['Enter', 'Tab', 'Escape', 'Backspace', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(String(action.key))) throw new Error('Unsupported key. Use Enter, Tab, Escape, Backspace or an arrow key.')
  if (action.action === 'scroll' && (!['up', 'down'].includes(String(action.direction)) || !Number.isInteger(action.pixels) || Number(action.pixels) < 1 || Number(action.pixels) > 5000)) throw new Error('Scroll requires direction up/down and pixels from 1 to 5000.')
  return action as FeedbackAction
}

async function observe(api: typeof chrome, tabId: number): Promise<FeedbackObservation> {
  const observation: FeedbackObservation = { ...await annotatedScreenshot(api, tabId), capturedAt: new Date().toISOString(), artifactErrors: {} }
  async function part(name: string, operation: () => Promise<void>) {
    try { await operation() } catch (error) { observation.artifactErrors[name] = errorText(error) }
  }
  await part('text', async () => {
    const result = await api.debugger.sendCommand({ tabId }, 'Runtime.evaluate', { expression: 'document.body?.innerText ?? ""', returnByValue: true, timeout: 5000 }) as { result?: { value?: string }; exceptionDetails?: unknown }
    if (result.exceptionDetails || typeof result.result?.value !== 'string') throw new Error('Page text unavailable')
    observation.readableText = result.result.value
  })
  await part('dom', async () => {
    const snapshot = await api.debugger.sendCommand({ tabId }, 'DOMSnapshot.captureSnapshot', { computedStyles: [], includeDOMRects: true, includePaintOrder: true }) as ListingDomSnapshot
    if (!snapshot?.documents?.length || !Array.isArray(snapshot.strings)) throw new Error('DOM snapshot unavailable')
    observation.domSnapshot = snapshot
  })
  await part('accessibility', async () => {
    await api.debugger.sendCommand({ tabId }, 'Accessibility.enable')
    const tree = await api.debugger.sendCommand({ tabId }, 'Accessibility.getFullAXTree', {}) as ListingAccessibilityTree
    if (!tree?.nodes?.length) throw new Error('Accessibility tree unavailable')
    observation.accessibilityTree = tree
  })
  return observation
}

async function execute(api: typeof chrome, tabId: number, captureId: string, action: FeedbackAction) {
  const { evaluate } = await annotationContext(api, tabId)
  // Serialize data as an argument, never interpolate feedback as executable code.
  const prepared = await evaluate<{ x?: number; y?: number }>(`(() => { if (!globalThis.__homeScoutScreenshotTagger) throw new Error('The page changed. Refresh the observation.'); return globalThis.__homeScoutScreenshotTagger.prepare(${JSON.stringify(action)}, ${JSON.stringify(captureId)}); })()`)
  if (!prepared) throw new Error('Target preparation returned no result')
  if (action.action === 'click') {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await api.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', { type, x: prepared.x, y: prepared.y, ...(type === 'mouseMoved' ? {} : { button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }) })
  } else if (action.action === 'type') {
    await api.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    await api.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
    if (action.value) await api.debugger.sendCommand({ tabId }, 'Input.insertText', { text: action.value })
  } else if (action.action === 'press') {
    const codes: Record<string, number> = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39 }
    for (const type of ['keyDown', 'keyUp']) await api.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', { type, key: action.key, code: action.key, windowsVirtualKeyCode: codes[action.key], ...(type === 'keyDown' && action.key === 'Enter' ? { text: '\r' } : {}) })
  }
  await new Promise(resolve => setTimeout(resolve, 350))
}

/** Durable deadlines survive worker suspension; no debugger is held while waiting. */
export function createProbeFeedback(api: typeof chrome) {
  const pending = new Set<string>()
  const publicSession = ({ id, expiresAt, targets }: StoredSession): FeedbackSession => ({ id, expiresAt, targets })
  async function save(session: StoredSession) {
    await api.storage.session.set({ [prefix + session.id]: session })
    await api.alarms.create(prefix + session.id, { when: session.expiresAt })
  }
  async function stop(id: string) { await api.storage.session.remove(prefix + id); await api.alarms.clear(prefix + id) }
  async function load(id: string, owner: string) {
    const session = (await api.storage.session.get(prefix + id))[prefix + id] as StoredSession | undefined
    if (!session || session.owner !== owner) throw new Error('Feedback session ended. Run the test again.')
    if (Date.now() >= session.expiresAt && !pending.has(id)) { await stop(id); throw new Error('Feedback timed out after 60 seconds without feedback. Run the test again.') }
    return session
  }
  api.alarms.onAlarm.addListener(alarm => {
    if (!alarm.name.startsWith(prefix)) return
    void (async () => {
      const id = alarm.name.slice(prefix.length)
      const session = (await api.storage.session.get(alarm.name))[alarm.name] as StoredSession | undefined
      if (session && !pending.has(id) && Date.now() >= session.expiresAt) await stop(id)
    })().catch(console.error)
  })
  return {
    async start(result: ProbeResult, owner: string): Promise<FeedbackSession | undefined> {
      if (!result.ok) return
      const targets: FeedbackTarget[] = []
      if (result.elements.captureId) targets.push({ tabId: result.tabId, captureId: result.elements.captureId, label: 'Results page' })
      for (const [index, listing] of (result.listings ?? []).entries()) if (listing.tabId !== undefined && listing.elements?.captureId) targets.push({ tabId: listing.tabId, captureId: listing.elements.captureId, label: `${index + 1}. ${listing.title || listing.address}` })
      if (!targets.length) return
      // One live feedback run per control page.
      const stored = await api.storage.session.get(null)
      for (const [key, value] of Object.entries(stored)) if (key.startsWith(prefix) && (value as StoredSession).owner === owner) await stop(key.slice(prefix.length))
      const session: StoredSession = { id: crypto.randomUUID(), owner, expiresAt: Date.now() + FEEDBACK_WAIT_MS, targets }
      await save(session)
      return publicSession(session)
    },
    async handle(message: { sessionId: string; tabId?: number; captureId?: string; feedback?: unknown; operation: 'action' | 'refresh' | 'status' | 'stop' }, owner: string): Promise<FeedbackReply> {
      let session: StoredSession | undefined
      let attached = false
      let locked = false
      let actionCompleted = false
      let focusEnabled = false
      try {
        session = await load(message.sessionId, owner)
        if (message.operation === 'status') return { ok: true, session: publicSession(session) }
        if (pending.has(session.id)) throw new Error('Another feedback operation is still running.')
        if (message.operation === 'stop') { await stop(session.id); return { ok: true } }
        pending.add(session.id); locked = true
        session.expiresAt = Date.now() + FEEDBACK_WAIT_MS
        await save(session)
        const target = session.targets.find(target => target.tabId === message.tabId)
        if (!target) throw new Error('Select a captured page from this feedback session.')
        const action = message.operation === 'action' ? parseFeedback(message.feedback) : undefined
        if (action && message.captureId !== target.captureId) throw new Error('Use the latest screenshot for the selected page. Refresh the observation.')
        await api.debugger.attach({ tabId: target.tabId }, '1.3'); attached = true
        let actionError: string | undefined
        if (action) {
          try {
            await api.debugger.sendCommand({ tabId: target.tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true }); focusEnabled = true
            await execute(api, target.tabId, target.captureId, action)
            actionCompleted = true
          } catch (error) { actionError = errorText(error) }
        }
        // Navigation can briefly replace the execution context. Only retry observation,
        // never the action, which could already have reached the website.
        let observation: FeedbackObservation | undefined
        for (let attempt = 0; attempt < 3; attempt++) {
          try { observation = await observe(api, target.tabId); break }
          catch (error) { if (attempt === 2) throw error; await new Promise(resolve => setTimeout(resolve, 500)) }
        }
        target.captureId = observation!.elements.captureId
        session.expiresAt = Date.now() + FEEDBACK_WAIT_MS
        const outputError = Object.entries(observation!.artifactErrors).map(([name, error]) => `${name}: ${error}`).join('; ')
        const error = actionError || outputError
        return { ok: !error, ...(error ? { error } : {}), observation, actionCompleted, session: publicSession(session) }
      } catch (error) {
        if (locked && session) session.expiresAt = Date.now() + FEEDBACK_WAIT_MS
        return { ok: false, error: errorText(error), actionCompleted, ...(session ? { session: publicSession(session) } : {}) }
      }
      finally {
        if (attached && message.tabId !== undefined) {
          if (focusEnabled) try { await api.debugger.sendCommand({ tabId: message.tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: false }) } catch { /* Detach clears it too. */ }
          try { await api.debugger.detach({ tabId: message.tabId }) } catch { /* Tab may have closed. */ }
        }
        if (locked && session) {
          try { await save(session) } finally { pending.delete(session.id) }
        }
      }
    },
  }
}
