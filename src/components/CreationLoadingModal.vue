<script setup lang="ts">
import { computed } from 'vue';
import { Loader2 } from 'lucide-vue-next';
import type { ActionLoadingTone } from '../services/actionLoading';

const props = withDefaults(
  defineProps<{
    isOpen: boolean;
    title?: string;
    itemName?: string;
    message?: string;
    tone?: ActionLoadingTone;
  }>(),
  {
    title: 'Processing...',
    itemName: '',
    message: 'Saving to the database and updating your workspace. Please wait...',
    tone: 'blue'
  }
);

const toneClasses = computed(() => {
  switch (props.tone) {
    case 'emerald':
      return {
        iconBox: 'bg-emerald-50 border-emerald-200 text-emerald-600',
        pill: 'text-emerald-700 bg-emerald-50 border-emerald-200/80'
      };
    case 'amber':
      return {
        iconBox: 'bg-amber-50 border-amber-200 text-amber-600',
        pill: 'text-amber-800 bg-amber-50 border-amber-200/80'
      };
    case 'rose':
      return {
        iconBox: 'bg-rose-50 border-rose-200 text-rose-600',
        pill: 'text-rose-700 bg-rose-50 border-rose-200/80'
      };
    default:
      return {
        iconBox: 'bg-blue-50 border-blue-200 text-blue-600',
        pill: 'text-blue-700 bg-blue-50 border-blue-200/80'
      };
  }
});
</script>

<template>
  <div
    v-if="isOpen"
    class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-[200]"
    role="status"
    aria-live="polite"
  >
    <div class="bg-white rounded-2xl max-w-sm w-full border border-slate-200 shadow-2xl p-6 text-center space-y-4 animate-in fade-in zoom-in-95 duration-150">
      <div
        class="w-12 h-12 rounded-2xl border flex items-center justify-center mx-auto"
        :class="toneClasses.iconBox"
      >
        <Loader2 class="w-6 h-6 animate-spin" />
      </div>
      <div class="space-y-1.5">
        <h3 class="text-base font-bold text-slate-900">{{ title }}</h3>
        <p
          v-if="itemName"
          class="text-xs font-semibold border rounded-lg px-3 py-1 inline-block max-w-full truncate"
          :class="toneClasses.pill"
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
