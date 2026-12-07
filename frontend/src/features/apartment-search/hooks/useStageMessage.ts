import { useEffect, useState } from 'react'
import { selectNextMessage, STAGE_MESSAGES } from '@/features/apartment-search/utils/stageMessages'

type Options = { taskId: string | null; occurrence: number | null; stage: string | null; eligible: boolean; select?: typeof selectNextMessage }

/** Index belongs only to the current occurrence; repeated polls do not reset it. */
export function useStageMessage({ taskId, occurrence, stage, eligible, select = selectNextMessage }: Options) {
  const identity = `${taskId}:${occurrence}`
  const [selection, setSelection] = useState({ identity, index: 0 })
  const messages = stage === null ? undefined : STAGE_MESSAGES[stage]
  useEffect(() => {
    if (!eligible || !messages || messages.length < 2) return
    const timer = window.setInterval(() => setSelection((previous) => ({ identity, index: select(messages, previous.identity === identity ? previous.index : 0) })), 5000)
    return () => window.clearInterval(timer)
  }, [identity, messages, eligible, select])
  const index = selection.identity === identity ? selection.index : 0
  return messages?.[index] ?? (stage ? 'Waiting for the next task update.' : 'Waiting for the first reported stage.')
}
