/** Preserve the backend's state while existing callers consume a simple directive. */
export { extensionDirectiveSchema as taskDirectiveSchema } from '../../frontend/src/features/apartment-search/types/task'
export type { TaskDirective } from '../../frontend/src/features/apartment-search/types/task'

/** A terminal conflict is authoritative, not a transient delivery failure. */
export class BackendTaskEndedError extends Error {
  constructor() { super('The backend task has already ended'); this.name = 'BackendTaskEndedError' }
}
