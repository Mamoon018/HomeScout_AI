/** Copy describes reported stages only; it never claims unreported browser actions. */
export const STAGE_MESSAGES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'Collecting listings': Object.freeze(['Your apartment search is in progress.', 'Waiting for the next search update.', 'Collection is the current search stage.']),
  'Waiting for sign-in': Object.freeze(['Waiting for you to sign in']),
  'Analyzing listings': Object.freeze(['Your search is in the analysis stage.', 'Waiting for the analysis update.', 'Analysis is still the current reported stage.']),
})

export function selectNextMessage(messages: readonly string[], current: number): number {
  if (messages.length < 2) return 0
  const selected = Math.floor(Math.random() * (messages.length - 1))
  return selected >= current ? selected + 1 : selected
}
