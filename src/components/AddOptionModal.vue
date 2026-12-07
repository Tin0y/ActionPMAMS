<script setup lang="ts">
import { ref, watch, computed, nextTick } from 'vue';
import { SystemDropdownOption, SystemOptionCategory, StudentOrganization } from '../types';
import { OPTION_CATEGORIES, saveDropdownOption } from '../services/optionsService';
import { INITIAL_ORGANIZATIONS } from '../data/initialData';
import { X, Plus, Check, AlertCircle, Building2 } from 'lucide-vue-next';
import { runWithActionLoading } from '../services/actionLoading';
import { confirmDiscardIfDirty, takeFormSnapshot } from '../services/unsavedGuard';

const props = defineProps<{
  isOpen: boolean;
  category?: SystemOptionCategory | string;
  categoryName?: string;
  editOption?: SystemDropdownOption | null;
  organizations?: StudentOrganization[];
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'saved', option: SystemDropdownOption): void;
}>();

const selectedCategory = ref<string>('fund_source');
const parentOrgId = ref<string>('');
const selectedRoleScopes = ref<string[]>(['college_org', 'central_org']);
const preferManualOverride = ref<boolean>(false);
const label = ref<string>('');
const value = ref<string>('');
const description = ref<string>('');
const order = ref<number>(1);
const isActive = ref<boolean>(true);
const isSubmitting = ref<boolean>(false);
const errorMessage = ref<string>('');
const nameInputRef = ref<HTMLInputElement | null>(null);

const isEditing = computed(() => !!props.editOption);
const isSubOrgCategory = computed(() => selectedCategory.value === 'sub_organization');
const isOfficerRoleCategory = computed(() => selectedCategory.value === 'officer_role');
const isSignatoryCategory = computed(() => selectedCategory.value === 'official_signatory');
const isAutoResolvableSignatory = computed(() => Boolean(props.editOption?.metadata?.autoResolveRole));

const ROLE_SCOPE_OPTIONS = [
  { key: 'college_org', label: 'College Student Organizations' },
  { key: 'central_org', label: 'Central / University-Wide Orgs' },
  { key: 'osd', label: 'OSD Office' },
  { key: 'ovcsas', label: 'OVCSAS Office' }
];

const availableParentOrgs = computed<StudentOrganization[]>(() => {
  const source = props.organizations && props.organizations.length > 0 ? props.organizations : INITIAL_ORGANIZATIONS;
  return source.filter(o => o && o.status !== 'Archived' && !['ADMIN', 'COLLEGE'].includes((o.id || '').toUpperCase()));
});

const resolvedCategoryName = computed(() => {
  if (props.categoryName) return props.categoryName;
  const found = OPTION_CATEGORIES.find(c => c.key === selectedCategory.value);
  return found ? found.name : selectedCategory.value;
});

const initialOptionSnapshot = ref('');

const captureOptionSnapshot = () =>
  takeFormSnapshot({
    selectedCategory: selectedCategory.value,
    parentOrgId: parentOrgId.value,
    selectedRoleScopes: selectedRoleScopes.value,
    preferManualOverride: preferManualOverride.value,
    label: label.value,
    value: value.value,
    description: description.value,
    order: order.value,
    isActive: isActive.value
  });

const requestCloseOptionModal = () => {
  const isDirty = Boolean(initialOptionSnapshot.value) && captureOptionSnapshot() !== initialOptionSnapshot.value;
  confirmDiscardIfDirty(isDirty, () => emit('close'));
};

watch(
  () => props.isOpen,
  (open) => {
    if (open) {
      errorMessage.value = '';
      if (props.editOption) {
        selectedCategory.value = props.editOption.category;
        parentOrgId.value = String(props.editOption.metadata?.parentOrgId || props.editOption.metadata?.parentOrgAcronym || '');
        selectedRoleScopes.value = Array.isArray(props.editOption.metadata?.scopes) && props.editOption.metadata.scopes.length > 0
          ? [...props.editOption.metadata.scopes]
          : ['college_org', 'central_org'];
        preferManualOverride.value = Boolean(props.editOption.metadata?.preferManualOverride);
        label.value = props.editOption.label;
        value.value = props.editOption.value;
        description.value = props.editOption.description || '';
        order.value = props.editOption.order || 1;
        isActive.value = props.editOption.isActive !== false;
      } else {
        selectedCategory.value = props.category || 'fund_source';
        parentOrgId.value = '';
        selectedRoleScopes.value = ['college_org', 'central_org'];
        preferManualOverride.value = false;
        label.value = '';
        value.value = '';
        description.value = '';
        order.value = 1;
        isActive.value = true;
      }
      initialOptionSnapshot.value = captureOptionSnapshot();
      nextTick(() => {
        nameInputRef.value?.focus();
      });
    }
  },
  { immediate: true }
);

// Auto-sync value with label cleanly when creating or when no distinct custom value exists
const onLabelInput = () => {
  if (isSignatoryCategory.value && isEditing.value) return;
  if (!isEditing.value || !value.value || value.value === props.editOption?.label) {
    value.value = label.value;
  }
};

const handleSave = async () => {
  const cleanLabel = label.value.trim();
  if (!cleanLabel) {
    errorMessage.value = isSignatoryCategory.value
      ? 'Please enter the official signatory name.'
      : 'Please enter an option name.';
    nameInputRef.value?.focus();
    return;
  }

  let metadata: Record<string, any> = { ...(props.editOption?.metadata || {}) };
  if (isSubOrgCategory.value) {
    if (!parentOrgId.value) {
      errorMessage.value = 'Please select the Parent Student Organization for this sub-organization.';
      return;
    }
    const matchedOrg = availableParentOrgs.value.find(
      o => o.id === parentOrgId.value || o.acronym === parentOrgId.value
    );
    metadata = {
      ...metadata,
      parentOrgId: matchedOrg?.id || parentOrgId.value,
      parentOrgAcronym: matchedOrg?.acronym || parentOrgId.value
    };
  }
  if (isOfficerRoleCategory.value) {
    if (selectedRoleScopes.value.length === 0) {
      errorMessage.value = 'Please select at least one scope where this officer/office role should appear.';
      return;
    }
    metadata = {
      ...metadata,
      scopes: [...selectedRoleScopes.value]
    };
  }
  if (isSignatoryCategory.value) {
    metadata = {
      ...metadata,
      preferManualOverride: isAutoResolvableSignatory.value ? preferManualOverride.value : true
    };
  }

  const resolvedValue = isSignatoryCategory.value && props.editOption?.value
    ? props.editOption.value
    : ((!isEditing.value || !value.value.trim()) ? cleanLabel : value.value.trim());

  isSubmitting.value = true;
  errorMessage.value = '';

  // Support comma-separated bulk entry when creating new Sub-Organizations
  const subOrgBatch = !isEditing.value && isSubOrgCategory.value
    ? Array.from(
        new Set(
          cleanLabel
            .split(',')
            .map(s => s.trim())
            .filter(Boolean)
        )
      )
    : [];

  try {
    if (subOrgBatch.length > 1) {
      let lastSaved: SystemDropdownOption | null = null;
      const baseOrder = Number(order.value) || 1;
      await runWithActionLoading(
        {
          title: 'Creating Sub-Organizations...',
          itemName: `${subOrgBatch.length} Sub-Organizations`,
          message: 'Saving all sub-organizations to the database. Please wait...',
          tone: 'blue'
        },
        async () => {
          for (let i = 0; i < subOrgBatch.length; i++) {
            const subName = subOrgBatch[i];
            try {
              lastSaved = await saveDropdownOption({
                category: selectedCategory.value as SystemOptionCategory,
                label: subName,
                value: subName,
                description: description.value.trim(),
                order: baseOrder + i,
                isActive: isActive.value,
                isSystemProtected: false,
                metadata
              });
            } catch (itemErr: any) {
              if (!String(itemErr?.message || '').toLowerCase().includes('already exists')) {
                throw itemErr;
              }
            }
          }
        }
      );

      if (lastSaved) {
        emit('saved', lastSaved);
      }
      emit('close');
      return;
    }

    const singleLabel = subOrgBatch.length === 1 ? subOrgBatch[0] : cleanLabel;
    const singleValue = subOrgBatch.length === 1 ? subOrgBatch[0] : resolvedValue;

    const saved = await runWithActionLoading(
      {
        title: isEditing.value ? 'Saving Option...' : 'Creating Option...',
        itemName: singleLabel,
        message: isEditing.value
          ? 'Updating option changes in the database. Please wait...'
          : 'Saving the new option to the database so it becomes available across all forms. Please wait...',
        tone: 'blue'
      },
      () =>
        saveDropdownOption({
          id: props.editOption?.id,
          category: selectedCategory.value as SystemOptionCategory,
          label: singleLabel,
          value: singleValue,
          description: description.value.trim(),
          order: Number(order.value) || 1,
          isActive: isActive.value,
          isSystemProtected: props.editOption?.isSystemProtected || false,
          metadata
        })
    );

    emit('saved', saved);
    emit('close');
  } catch (err: any) {
    errorMessage.value = err.message || 'Failed to save option.';
  } finally {
    isSubmitting.value = false;
  }
};
</script>

<template>
  <div
    v-if="isOpen && !isSubmitting"
    class="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150"
    @click.self="requestCloseOptionModal"
  >
    <div class="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-200 animate-in zoom-in-95 duration-150">
      
      <!-- Modal Header -->
      <div class="px-5 py-4 bg-gradient-to-r from-blue-900 to-indigo-900 text-white flex items-center justify-between">
        <div class="flex items-center gap-2.5">
          <div class="w-8 h-8 rounded-xl bg-white/10 flex items-center justify-center font-bold">
            <Plus v-if="!isEditing" class="w-4 h-4 text-white" />
            <span v-else class="text-xs">✎</span>
          </div>
          <div>
            <h3 class="text-sm font-black tracking-tight">
              {{ isEditing ? 'Edit Option' : 'Add New Option' }}
            </h3>
            <p class="text-[11px] text-blue-100/80">
              {{ isEditing ? 'Update option in' : 'Create new option for' }} <strong class="text-white">{{ resolvedCategoryName }}</strong>
            </p>
          </div>
        </div>

        <button
          type="button"
          @click="emit('close')"
          class="p-1 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition cursor-pointer"
        >
          <X class="w-5 h-5" />
        </button>
      </div>

      <!-- Modal Body Form -->
      <form @submit.prevent="handleSave" class="p-5 space-y-4 text-xs">
        
        <!-- Error Alert -->
        <div v-if="errorMessage" class="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl flex items-start gap-2">
          <AlertCircle class="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
          <span class="font-medium text-xs leading-relaxed">{{ errorMessage }}</span>
        </div>

        <!-- Category (Read-only or selectable) -->
        <div>
          <label class="block font-bold text-slate-700 mb-1">Target Category</label>
          <select
            v-model="selectedCategory"
            :disabled="!!props.category || isEditing"
            class="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-slate-900 font-semibold focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-75"
          >
            <option v-for="cat in OPTION_CATEGORIES" :key="cat.key" :value="cat.key">
              {{ cat.name }} ({{ cat.description }})
            </option>
          </select>
        </div>

        <!-- Parent Student Organization (only for Sub-Organizations) -->
        <div v-if="isSubOrgCategory">
          <label class="block font-bold text-slate-800 mb-1 flex items-center gap-1.5">
            <Building2 class="w-3.5 h-3.5 text-indigo-600" />
            <span>Parent Student Organization <span class="text-rose-500">*</span></span>
          </label>
          <select
            v-model="parentOrgId"
            required
            class="w-full px-3 py-2 bg-white border border-slate-300 rounded-xl text-slate-900 font-semibold focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="" disabled>Select Parent Organization</option>
            <option v-for="org in availableParentOrgs" :key="org.id" :value="org.id">
              {{ org.acronym }} – {{ org.name }}
            </option>
          </select>
        </div>

        <!-- Option Name / Label -->
        <div>
          <label class="block font-bold text-slate-800 mb-1 flex items-center justify-between">
            <span>{{ isSignatoryCategory ? 'Official Signatory Name' : 'Option Name / Display Label' }} <span class="text-rose-500">*</span></span>
            <span class="text-[10px] text-slate-400 font-normal">{{ isSignatoryCategory ? 'Printed on DAD & ACRPT' : 'Shown in dropdowns' }}</span>
          </label>
          <input
            ref="nameInputRef"
            type="text"
            required
            v-model="label"
            @input="onLabelInput"
            :placeholder="isSignatoryCategory ? 'e.g. ELNOR C. ROA, PhD' : (isSubOrgCategory && !isEditing ? 'e.g. BITS, SYAHR, JPMAP, JMA (comma-separated for multiple)' : 'e.g. External Sponsorship / Science Complex')"
            class="w-full px-3 py-2 border border-slate-300 rounded-xl font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
          />
          <p v-if="isSubOrgCategory && !isEditing" class="text-[10px] text-indigo-700 mt-1 font-medium">
            Tip: Separate multiple sub-organizations with commas to add them all at once.
          </p>
        </div>

        <!-- Optional Description / Position Title -->
        <div>
          <label class="block font-bold text-slate-700 mb-1">
            {{ isSignatoryCategory ? 'Official Title / Position' : 'Description / Notes' }}
            <span v-if="!isSignatoryCategory" class="text-slate-400 font-normal">(Optional)</span>
          </label>
          <input
            type="text"
            v-model="description"
            :placeholder="isSignatoryCategory ? 'e.g. Chancellor / Director, OSD' : 'e.g. Approved sponsor funding, donor grants'"
            class="w-full px-3 py-2 border border-slate-300 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
          />
        </div>

        <!-- Signatory Auto-Resolve Override Toggle (for OSD Director & OVCSAS) -->
        <div v-if="isSignatoryCategory && isAutoResolvableSignatory" class="p-3 bg-amber-50/70 border border-amber-200 rounded-xl space-y-1.5">
          <label class="inline-flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              v-model="preferManualOverride"
              class="w-4 h-4 mt-0.5 text-amber-600 rounded border-amber-300 focus:ring-amber-500"
            />
            <div>
              <span class="text-xs font-bold text-amber-950 block">Override live account auto-resolve</span>
              <span class="text-[11px] text-amber-800 leading-snug block">
                When unchecked, this signatory auto-fills from the active account in the system (falling back to the name above if none exists). Check to always force the name above.
              </span>
            </div>
          </label>
        </div>

        <!-- Officer Role Scopes (for officer_role category) -->
        <div v-if="isOfficerRoleCategory" class="p-3 bg-sky-50/70 border border-sky-200 rounded-xl space-y-2">
          <span class="block text-xs font-bold text-sky-950">Applies To Organizations / Offices:</span>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            <label
              v-for="sc in ROLE_SCOPE_OPTIONS"
              :key="sc.key"
              class="inline-flex items-center gap-2 cursor-pointer text-[11px] font-semibold text-slate-700"
            >
              <input
                type="checkbox"
                :value="sc.key"
                v-model="selectedRoleScopes"
                class="w-3.5 h-3.5 text-blue-600 rounded border-slate-300 focus:ring-blue-600"
              />
              <span>{{ sc.label }}</span>
            </label>
          </div>
        </div>

        <!-- Status & Order Row -->
        <div class="grid grid-cols-2 gap-3 pt-1">
          <div>
            <label class="block font-bold text-slate-700 mb-1">Display Order</label>
            <input
              type="number"
              min="1"
              v-model.number="order"
              class="w-full px-3 py-1.5 border border-slate-300 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
            />
          </div>

          <div class="flex items-center pt-5">
            <label class="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                v-model="isActive"
                class="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-600"
              />
              <span class="text-xs font-bold text-slate-700">Active Status</span>
            </label>
          </div>
        </div>

        <p class="text-[11px] text-slate-500 italic bg-blue-50/60 p-2.5 rounded-xl border border-blue-100">
          Newly added options are saved immediately in the system database and become accessible to all officers in real-time.
        </p>

        <!-- Footer Buttons -->
        <div class="pt-3 border-t border-slate-100 flex items-center justify-end gap-2.5">
          <button
            type="button"
            @click="emit('close')"
            class="btn-secondary cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            :disabled="isSubmitting"
            class="btn-primary flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Check class="w-4 h-4" />
            <span>{{ isSubmitting ? 'Saving...' : (isEditing ? 'Save Changes' : 'Save Option') }}</span>
          </button>
        </div>

      </form>

    </div>
  </div>
</template>

