import { captureLayoutError } from '../../browser-extension/src/captureLayoutDiagnostics'

export const ANNOTATION_CONTAINER_ID = 'playwright-highlight-container'
export type AnnotationElements = ReadonlyMap<number, { node: HTMLElement }>

/** Use main-viewport coordinates, including same-origin iframe offsets. */
export function targetRects(node: HTMLElement, elementId?: number) {
  if (!node.isConnected) throw captureLayoutError('TARGET_REPLACED', elementId)
  let owner = node.ownerDocument
  let x = 0, y = 0
  while (owner !== document) {
    const frame = owner.defaultView?.frameElement as HTMLIFrameElement | null
    if (!frame?.isConnected || frame.contentDocument !== owner) throw captureLayoutError('TARGET_FRAME_CHANGED', elementId)
    const rect = frame.getBoundingClientRect()
    x += rect.left; y += rect.top
    owner = frame.ownerDocument
  }
  return Array.from(node.getClientRects(), rect => ({ x: rect.x + x, y: rect.y + y, width: rect.width, height: rect.height }))
}

/** Rebuild overlays from the exact indexed nodes, after the layout has settled. */
export function renderScreenshotAnnotations(elements: AnnotationElements) {
  document.getElementById(ANNOTATION_CONTAINER_ID)?.remove()
  const container = document.createElement('div')
  container.id = ANNOTATION_CONTAINER_ID
  Object.assign(container.style, { position: 'fixed', inset: '0', pointerEvents: 'none', zIndex: '2147483640' })
  document.documentElement.appendChild(container)
  for (const [id, { node }] of elements) {
    const rects = targetRects(node, id).filter(rect => rect.width > 0 && rect.height > 0)
    for (const [index, rect] of rects.entries()) {
      const outline = document.createElement('div')
      outline.dataset.elementId = String(id)
      outline.dataset.rectIndex = String(index)
      Object.assign(outline.style, { position: 'fixed', left: `${rect.x}px`, top: `${rect.y}px`,
        width: `${rect.width}px`, height: `${rect.height}px`, boxSizing: 'border-box', margin: '0', padding: '0',
        border: '0', backgroundColor: 'transparent', outline: '1px dashed #607d8b', outlineOffset: '2px', pointerEvents: 'none' })
      container.appendChild(outline)
    }
    const first = rects[0]
    if (!first) continue
    const label = document.createElement('div')
    label.className = 'playwright-highlight-label'
    label.textContent = String(id)
    Object.assign(label.style, { position: 'fixed', background: '#263238', color: '#ffffff', padding: '1px 4px',
      borderRadius: '4px', fontFamily: 'Arial, sans-serif', fontSize: `${Math.min(12, Math.max(8, first.height / 2))}px`,
      lineHeight: 'normal', margin: '0', pointerEvents: 'none' })
    container.appendChild(label)
    const top = first.y >= label.offsetHeight + 3 ? first.y - label.offsetHeight - 3 : first.y + 3
    label.style.top = `${Math.max(0, Math.min(top, innerHeight - label.offsetHeight))}px`
    label.style.left = `${Math.max(0, Math.min(first.x + first.width - label.offsetWidth, innerWidth - label.offsetWidth))}px`
  }
}

/** Reject CSS/layout interference with the overlays themselves, as well as target movement. */
export function validateScreenshotAnnotations(elements: AnnotationElements) {
  const container = document.getElementById(ANNOTATION_CONTAINER_ID)
  if (!container) throw captureLayoutError('ANNOTATION_MISSING')
  const outlines = [...container.querySelectorAll<HTMLElement>('[data-element-id]')]
  let expected = 0
  for (const [id, { node }] of elements) {
    const rects = targetRects(node, id).filter(rect => rect.width > 0 && rect.height > 0)
    expected += rects.length
    for (const [index, rect] of rects.entries()) {
      const outline = outlines.find(item => item.dataset.elementId === String(id) && item.dataset.rectIndex === String(index))
      const drawn = outline?.getBoundingClientRect()
      if (!drawn || ['x', 'y', 'width', 'height'].some(key =>
        Math.abs(drawn[key as keyof typeof rect] - rect[key as keyof typeof rect]) > 0.5)) {
        throw captureLayoutError('ANNOTATION_MISALIGNED', id)
      }
    }
  }
  if (outlines.length !== expected || container.querySelectorAll('.playwright-highlight-label').length !== elements.size) {
    throw captureLayoutError('ANNOTATION_INVENTORY_CHANGED')
  }
}
