export type CaptureActivityContext = { task_id?: string; ss_id?: string; tab_id?: number; attempt?: number; source: 'worker' | 'page' }
export type CaptureActivityRunner = <T>(activity: string, operation: () => T | Promise<T>) => Promise<T>

/** Time awaited capture work without logging its inputs, return values or raw errors. */
export function createCaptureActivityLogger(context: CaptureActivityContext, scope: 'capture' | 'action' = 'capture'): CaptureActivityRunner {
  return async (activity, operation) => {
    const started = performance.now()
    const emit = (status: 'started' | 'completed' | 'failed', error?: unknown) => {
      const event = { event: `apartment.extension.${scope}_activity`, timestamp: new Date().toISOString(),
        ...context, activity, status, duration_ms: Math.round((performance.now() - started) * 1000) / 1000,
        ...(status === 'failed' ? { error_class: error instanceof TypeError ? 'TypeError' : error instanceof RangeError ? 'RangeError' : 'Error' } : {}) }
      if (status === 'failed') console.warn(JSON.stringify(event))
      else console.info(JSON.stringify(event))
    }
    emit('started')
    try { const result = await operation(); emit('completed'); return result }
    catch (error) { emit('failed', error); throw error }
  }
}
