import { z } from 'zod'
import { TARGET_SITES } from '@/features/apartment-search/types/targetSite'

const KEY = 'homescout.r1.brief.v1'
const draftSchema = z.object({ runId: z.string().nullable(), brief: z.string(), site: z.enum(TARGET_SITES).nullable() })
type BriefDraft = z.infer<typeof draftSchema>

/** Keep the submitted brief and website tied to one interpretation in this tab. */
export function loadBrief(runId: string): BriefDraft | null {
  try {
    const parsed = draftSchema.safeParse(JSON.parse(sessionStorage.getItem(KEY) ?? 'null'))
    return parsed.success && parsed.data.runId === runId ? parsed.data : null
  } catch { return null }
}

export function saveBrief(draft: BriefDraft): void {
  sessionStorage.setItem(KEY, JSON.stringify(draftSchema.parse(draft)))
}

export function clearBrief(): void {
  sessionStorage.removeItem(KEY)
}
