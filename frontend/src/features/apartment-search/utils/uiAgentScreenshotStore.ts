/** Keep full screenshots out of React history; read only the selected turn's images. */
export function createUIAgentScreenshotStore(factory?: IDBFactory) {
  let connection: Promise<IDBDatabase> | undefined
  function open() {
    return connection ??= new Promise((resolve, reject) => {
      const source = factory ?? globalThis.indexedDB
      if (!source) { reject(new Error('Screenshot storage is unavailable')); return }
      const request = source.open('homescout-ui-agent-screenshots', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('images', { keyPath: ['task_id', 'ss_id'] })
      request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); connection = undefined }; resolve(request.result) }
      request.onerror = () => { connection = undefined; reject(request.error) }
      request.onblocked = () => { connection = undefined; reject(new Error('Screenshot storage is blocked')) }
    })
  }
  return {
    async put(task_id: string, ss_id: string, image: string) {
      const db = await open()
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('images', 'readwrite')
        tx.oncomplete = () => resolve()
        tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Screenshot could not be saved'))
        tx.objectStore('images').put({ task_id, ss_id, image })
      })
    },
    async get(task_id: string, ss_id: string): Promise<string | undefined> {
      const db = await open()
      return new Promise((resolve, reject) => {
        const request = db.transaction('images', 'readonly').objectStore('images').get([task_id, ss_id])
        request.onsuccess = () => resolve(request.result?.image)
        request.onerror = () => reject(request.error)
      })
    },
  }
}
export const uiAgentScreenshotStore = createUIAgentScreenshotStore()
