import { ref } from 'vue';

export interface UnsavedPromptState {
  isOpen: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
}

export const unsavedPromptState = ref<UnsavedPromptState>({
  isOpen: false,
  title: 'Unsaved Changes',
  message: 'Are you sure you want to exit? Any unsaved progress will be lost.',
  confirmLabel: 'Discard & Exit',
  cancelLabel: 'Keep Editing'
});

let pendingConfirmCallback: (() => void) | null = null;

/**
 * Safely serializes form state into a comparable snapshot string.
 */
export function takeFormSnapshot(value: unknown): string {
  try {
    return JSON.stringify(value ?? null);
  } catch {
    return '';
  }
}

/**
 * Guards modal dismissal (e.g., accidental click outside backdrop):
 * - Closes immediately if there are no unsaved changes.
 * - Opens a confirmation prompt if unsaved changes are detected.
 */
export function confirmDiscardIfDirty(
  hasUnsavedChanges: boolean,
  onConfirmClose: () => void,
  options?: {
    title?: string;
    message?: string;
    confirmLabel?: string;
    cancelLabel?: string;
  }
): void {
  if (!hasUnsavedChanges) {
    onConfirmClose();
    return;
  }

  pendingConfirmCallback = onConfirmClose;
  unsavedPromptState.value = {
    isOpen: true,
    title: options?.title || 'Unsaved Changes',
    message: options?.message || 'Are you sure you want to exit? Any unsaved progress will be lost.',
    confirmLabel: options?.confirmLabel || 'Discard & Exit',
    cancelLabel: options?.cancelLabel || 'Keep Editing'
  };
}

export function resolveUnsavedPrompt(confirmed: boolean): void {
  const cb = pendingConfirmCallback;
  pendingConfirmCallback = null;
  unsavedPromptState.value.isOpen = false;
  if (confirmed && cb) {
    cb();
  }
}
