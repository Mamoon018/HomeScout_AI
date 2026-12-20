import type { ElementState } from '../src/features/apartment-search/types/elementState'

/** Use native label association, including hidden checkbox inputs, without guessing CSS state. */
export function captureElementState(element_id: number, node: HTMLElement): ElementState {
  const control = node instanceof HTMLLabelElement && node.control instanceof HTMLElement ? node.control : node
  const state: ElementState = {
    element_id, tag: node.tagName.toLowerCase(),
    label: (node.getAttribute('aria-label') || node.innerText || node.getAttribute('name') || '').trim().slice(0, 160),
    control_source: control === node ? 'element' : 'label_control', control_tag: control.tagName.toLowerCase(),
  }
  const role = control.getAttribute('role')
  if (role) state.role = role
  if (control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type)) {
    state.checked = control.checked
    state.indeterminate = control.indeterminate
  }
  if (control instanceof HTMLOptionElement) state.selected = control.selected
  if (control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement ||
      (control instanceof HTMLInputElement && !['password', 'hidden', 'checkbox', 'radio'].includes(control.type))) state.value = control.value.slice(0, 20000)
  if ('disabled' in control) state.disabled = Boolean(control.disabled)
  const checked = control.getAttribute('aria-checked'), pressed = control.getAttribute('aria-pressed')
  const selected = control.getAttribute('aria-selected'), expanded = control.getAttribute('aria-expanded')
  if (checked === 'true' || checked === 'false' || checked === 'mixed') state.aria_checked = checked
  if (pressed === 'true' || pressed === 'false' || pressed === 'mixed') state.aria_pressed = pressed
  if (selected === 'true' || selected === 'false') state.aria_selected = selected
  if (expanded === 'true' || expanded === 'false') state.aria_expanded = expanded
  const dataState = control.getAttribute('data-state')
  if (dataState) state.data_state = dataState.slice(0, 80)
  return state
}

/** Keep actual fills and borders visible; annotation styling never indicates control state. */
export function styleScreenshotAnnotations(elements: ReadonlyMap<number, { node: HTMLElement }>) {
  const container = document.getElementById('playwright-highlight-container')
  if (!container) return
  for (const overlay of container.children) {
    if (!(overlay instanceof HTMLElement)) continue
    if (overlay.classList.contains('playwright-highlight-label')) {
      overlay.style.background = '#263238'
      overlay.style.color = '#ffffff'
      const node = elements.get(Number(overlay.textContent))?.node
      if (node) {
        const rect = node.getBoundingClientRect()
        // Prefer just above the target so badges do not cover the control's selected border.
        const top = rect.top >= overlay.offsetHeight + 3 ? rect.top - overlay.offsetHeight - 3 : rect.top + 3
        overlay.style.top = `${Math.max(0, Math.min(top, innerHeight - overlay.offsetHeight))}px`
      }
    } else {
      overlay.style.backgroundColor = 'transparent'
      overlay.style.border = '0'
      overlay.style.outline = '1px dashed #607d8b'
      overlay.style.outlineOffset = '2px'
    }
  }
}
