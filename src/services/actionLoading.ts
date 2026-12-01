import { ref } from 'vue';

export type ActionLoadingTone = 'blue' | 'emerald' | 'amber' | 'rose';

export interface ActionLoadingOptions {
  title: string;
  itemName?: string;
  message?: string;
  tone?: ActionLoadingTone;
}

export interface ActionLoadingState {
  isOpen: boolean;
  title: string;
  itemName: string;
  message: string;
  tone: ActionLoadingTone;
}

export const actionLoadingState = ref<ActionLoadingState>({
  isOpen: false,
  title: 'Processing...',
  itemName: '',
  message: 'Saving changes to the database. Please wait...',
  tone: 'blue'
});

let activeCount = 0;

export function showActionLoading(options: ActionLoadingOptions): void {
  activeCount += 1;
  actionLoadingState.value = {
    isOpen: true,
    title: options.title,
    itemName: options.itemName || '',
    message: options.message || 'Saving changes to the database. Please wait...',
    tone: options.tone || 'blue'
  };
}

export function hideActionLoading(): void {
  activeCount = Math.max(0, activeCount - 1);
  if (activeCount === 0) {
    actionLoadingState.value = {
      ...actionLoadingState.value,
      isOpen: false
    };
  }
}

export async function runWithActionLoading<T>(
  options: ActionLoadingOptions,
  task: () => Promise<T>
): Promise<T> {
  showActionLoading(options);
  try {
    return await task();
  } finally {
    hideActionLoading();
  }
}
