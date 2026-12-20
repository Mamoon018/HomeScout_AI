export type CaptureLayoutDiagnostic = { reason: string; element_id?: number; detail?: string }

/** Messages cross the CDP boundary; include only codes/IDs, never page text or URLs. */
export function captureLayoutError(reason: string, elementId?: number, detail?: string) {
  return new Error(`CAPTURE_LAYOUT_UNSTABLE:${reason}${elementId === undefined ? '' : `:element=${elementId}`}${detail ? `:detail=${detail}` : ''}`)
}

export function captureLayoutDiagnostic(error: Error): CaptureLayoutDiagnostic {
  const reason = error.message.match(/CAPTURE_LAYOUT_UNSTABLE:([A-Z][A-Z_]+)/)?.[1] ?? 'UNKNOWN'
  const element = error.message.match(/:element=(\d+)/)?.[1]
  const detail = error.message.match(/:detail=([a-zA-Z0-9_-]+)/)?.[1]
  return { reason, ...(element === undefined ? {} : { element_id: Number(element) }), ...(detail ? { detail } : {}) }
}
