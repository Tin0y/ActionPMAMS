<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import {
  type ControlDocType,
  formatControlNumber,
  parseControlNumberParts
} from '../utils/controlNumber';
import { getCampusCode } from '../services/optionsService';

const props = withDefaults(
  defineProps<{
    modelValue?: string;
    docType: ControlDocType;
    orgCode: string;
    yearCode: string;
    disabled?: boolean;
  }>(),
  {
    modelValue: '',
    disabled: false
  }
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
}>();

const numPart = ref('');
const revPart = ref('');
let isSyncingFromProp = false;

const campusCode = computed(() => getCampusCode());
const cleanOrg = computed(() => (props.orgCode || 'SSC').trim().toUpperCase());
const cleanYear = computed(() => (props.yearCode || String(new Date().getFullYear())).trim());

const composedValue = computed(() =>
  formatControlNumber(props.docType, cleanOrg.value, numPart.value, cleanYear.value, revPart.value)
);

// Sync local num/rev inputs whenever external modelValue or org/year changes
watch(
  [() => props.modelValue, () => props.docType, cleanOrg, cleanYear],
  ([val]) => {
    if (val === composedValue.value) return;
    isSyncingFromProp = true;
    const parsed = parseControlNumberParts(val, props.docType);
    numPart.value = parsed.num;
    revPart.value = parsed.rev;
    isSyncingFromProp = false;
  },
  { immediate: true }
);

// Emit composed control number whenever user edits NUM or REV
watch([numPart, revPart], () => {
  if (isSyncingFromProp) return;
  emit('update:modelValue', composedValue.value);
});
</script>

<template>
  <div class="col-span-1 md:col-span-2 bg-slate-50/80 p-3.5 rounded-xl border border-slate-200">
    <div class="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
      <label class="block font-bold text-slate-700 text-xs uppercase tracking-wide">
        Control Number <span class="text-red-500">*</span>
      </label>
      <span class="text-[10px] font-mono text-slate-500">
        Format: {{ campusCode }}-[ORG]-{{ docType }}-[NUM]-[YEAR]-REV[REV]
      </span>
    </div>

    <div class="flex items-center gap-1.5 py-0.5 flex-wrap text-xs sm:text-sm font-bold text-slate-800 font-mono">
      <span
        class="px-2.5 py-1.5 rounded-lg bg-slate-200/80 border border-slate-300 text-slate-900 select-none text-xs"
        title="Automatically filled from Institution, Organization, and Document Type"
      >
        {{ campusCode }}-{{ cleanOrg }}-{{ docType }}-
      </span>

      <input
        type="text"
        v-model="numPart"
        :disabled="disabled"
        maxlength="12"
        placeholder="____ (Control No.)"
        class="w-36 px-2.5 py-1.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-900 font-bold text-xs text-center bg-white shadow-2xs disabled:bg-slate-100 disabled:text-slate-500"
      />

      <span
        class="px-2.5 py-1.5 rounded-lg bg-slate-200/80 border border-slate-300 text-slate-900 select-none text-xs"
        title="Automatically filled Year and Revision prefix"
      >
        -{{ cleanYear }}-REV
      </span>

      <input
        type="text"
        v-model="revPart"
        :disabled="disabled"
        maxlength="6"
        placeholder="___ (Rev)"
        class="w-24 px-2.5 py-1.5 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-900 font-bold text-xs text-center bg-white shadow-2xs disabled:bg-slate-100 disabled:text-slate-500"
      />
    </div>
  </div>
</template>
