<script setup lang="ts">
import { AlertTriangle, X } from 'lucide-vue-next';
import { unsavedPromptState, resolveUnsavedPrompt } from '../services/unsavedGuard';
</script>

<template>
  <Teleport to="body">
    <div
      v-if="unsavedPromptState.isOpen"
      class="fixed inset-0 z-[220] flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-xs animate-in fade-in duration-150"
      @click.self="resolveUnsavedPrompt(false)"
    >
      <div class="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden animate-in zoom-in-95 duration-150">
        <!-- Header -->
        <div class="px-5 py-4 bg-amber-500 text-white flex items-center justify-between gap-3">
          <div class="flex items-center gap-2.5">
            <div class="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
              <AlertTriangle class="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 class="text-sm font-extrabold leading-tight">
                {{ unsavedPromptState.title }}
              </h3>
              <p class="text-[11px] text-amber-50/90">
                Confirm before closing this form
              </p>
            </div>
          </div>
          <button
            type="button"
            @click="resolveUnsavedPrompt(false)"
            class="p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-black/15 transition-colors cursor-pointer"
            title="Keep Editing"
          >
            <X class="w-4 h-4" />
          </button>
        </div>

        <!-- Body -->
        <div class="p-5 text-xs text-slate-700 leading-relaxed space-y-2">
          <p class="font-semibold text-slate-900 text-sm">
            {{ unsavedPromptState.message }}
          </p>
          <p class="text-xs text-slate-500">
            Click <strong>{{ unsavedPromptState.cancelLabel }}</strong> to stay and save your changes, or <strong>{{ unsavedPromptState.confirmLabel }}</strong> to close without saving.
          </p>
        </div>

        <!-- Footer -->
        <div class="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
          <button
            type="button"
            @click="resolveUnsavedPrompt(false)"
            class="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            {{ unsavedPromptState.cancelLabel }}
          </button>
          <button
            type="button"
            @click="resolveUnsavedPrompt(true)"
            class="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors shadow-xs cursor-pointer"
          >
            {{ unsavedPromptState.confirmLabel }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
