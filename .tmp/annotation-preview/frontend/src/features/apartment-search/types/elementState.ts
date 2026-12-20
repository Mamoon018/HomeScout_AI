/** Observed control semantics for one capture-local element, never a visual guess. */
export type ElementState = {
  element_id: number; tag: string; label: string; role?: string;
  control_source: 'element' | 'label_control'; control_tag: string;
  checked?: boolean; indeterminate?: boolean; selected?: boolean;
  aria_checked?: 'true' | 'false' | 'mixed'; aria_pressed?: 'true' | 'false' | 'mixed';
  aria_selected?: 'true' | 'false'; aria_expanded?: 'true' | 'false';
  data_state?: string; value?: string; disabled?: boolean;
}
