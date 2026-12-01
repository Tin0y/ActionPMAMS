<script setup lang="ts">
import { Loader2 } from 'lucide-vue-next';

withDefaults(
  defineProps<{
    isOpen: boolean;
    title?: string;
    itemName?: string;
    message?: string;
  }>(),
  {
    title: 'Creating...',
    itemName: '',
    message: 'Saving to the database and updating your workspace. Please wait...'
  }
);
</script>

<template>
  <div
    v-if="isOpen"
    class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-[120]"
    role="status"
    aria-live="polite"
  >
    <div class="bg-white rounded-2xl max-w-sm w-full border border-slate-200 shadow-2xl p-6 text-center space-y-4 animate-in fade-in zoom-in-95 duration-150">
      <div class="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center mx-auto">
        <Loader2 class="w-6 h-6 animate-spin" />
      </div>
      <div class="space-y-1.5">
        <h3 class="text-base font-bold text-slate-900">{{ title }}</h3>
        <p
          v-if="itemName"
          class="text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200/80 rounded-lg px-3 py-1 inline-block max-w-full truncate"
        >
          {{ itemName }}
        </p>
        <p class="text-xs text-slate-500 leading-relaxed">
          {{ message }}
        </p>
      </div>
    </div>
  </div>
</template>
