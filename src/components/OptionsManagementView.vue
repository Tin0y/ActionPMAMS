<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { SystemDropdownOption, SystemOptionCategory, Activity, StudentOrganization, UserAccount, ActionPlanTemplate, FiscalYear } from '../types';
import { 
  systemOptions, 
  isOptionsBackendSynced,
  syncOptionsWithBackend,
  OPTION_CATEGORIES, 
  OptionCategoryConfig,
  saveDropdownOption,
  toggleDropdownOptionActive,
  deleteDropdownOption,
  reorderDropdownOptions,
  countOptionUsage,
  getCampusCode,
  getOrgRegPrefix,
  getEmailDomain,
  getDocumentHeaderUrl,
  getDocumentFooterUrl,
  saveSystemSetting
} from '../services/optionsService';
import { uploadStoredFile } from '../services/fileService';
import { getMsunHeaderUrl, getMsunFooterUrl } from '../utils/msunHeaderFooter';
import {
  getActionPlanTemplates,
  syncTemplatesWithBackend,
  setDefaultTemplateInDb,
  publishTemplateInDb,
  duplicateTemplateInDb,
  deleteTemplateFromDb,
  getFiscalYears,
  saveFiscalYearToDb
} from '../services/db';
import AddOptionModal from './AddOptionModal.vue';
import { runWithActionLoading } from '../services/actionLoading';
import { 
  Sliders, 
  Plus, 
  Search, 
  Check, 
  X, 
  Edit3, 
  Trash2, 
  ArrowUp, 
  ArrowDown, 
  ShieldAlert, 
  ShieldCheck, 
  Info, 
  CheckCircle2, 
  AlertTriangle,
  RotateCcw,
  Building2,
  Calendar,
  Clock,
  AlertCircle,
  FileSpreadsheet,
  Star,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Upload,
  Save,
  Globe
} from 'lucide-vue-next';
import { areVenuesMatching, getActivityConflictSummary, ConflictItem } from '../utils/conflictDetection';

const props = defineProps<{
  activities: Activity[];
  organizations: StudentOrganization[];
  currentUser?: UserAccount | null;
}>();

const emit = defineEmits<{
  (e: 'openTemplateBuilder', templateId?: string): void;
}>();

// Top-level Options Manager section: 'options' | 'templates' | 'settings'
const activeManagerSection = ref<'options' | 'templates' | 'settings'>('options');

// System Settings & Document Branding form state
const campusCodeInput = ref(getCampusCode());
const orgRegPrefixInput = ref(getOrgRegPrefix());
const emailDomainInput = ref(getEmailDomain());
const headerFileInputRef = ref<HTMLInputElement | null>(null);
const footerFileInputRef = ref<HTMLInputElement | null>(null);
const currentHeaderPreviewUrl = computed(() => getMsunHeaderUrl());
const currentFooterPreviewUrl = computed(() => getMsunFooterUrl());
const isCustomHeaderImage = computed(() => getDocumentHeaderUrl() !== '/msun-header.png');
const isCustomFooterImage = computed(() => getDocumentFooterUrl() !== '/msun-footer.png');
const currentYearPreview = new Date().getFullYear();

const syncSettingsInputs = () => {
  campusCodeInput.value = getCampusCode();
  orgRegPrefixInput.value = getOrgRegPrefix();
  emailDomainInput.value = getEmailDomain();
};

// DB-backed Action Plan Templates & Fiscal Years state
const actionPlanTemplates = ref<ActionPlanTemplate[]>([]);
const fiscalYearsList = ref<FiscalYear[]>([]);

const refreshTemplatesAndFiscalYears = () => {
  actionPlanTemplates.value = [...getActionPlanTemplates()].sort(
    (a, b) => (Boolean(b.isDefault) ? 1 : 0) - (Boolean(a.isDefault) ? 1 : 0)
  );
  fiscalYearsList.value = [...getFiscalYears()];
};

// UI Filter States
const activeCategoryFilter = ref<string>('ALL');
const searchQuery = ref<string>('');
const statusFilter = ref<'ALL' | 'ACTIVE' | 'DEACTIVATED'>('ALL');

// Modal States
const isAddModalOpen = ref<boolean>(false);
const editingOption = ref<SystemDropdownOption | null>(null);
const feedbackMessage = ref<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

onMounted(() => {
  syncOptionsWithBackend()
    .then(() => syncSettingsInputs())
    .catch(() => {});
  syncSettingsInputs();
  refreshTemplatesAndFiscalYears();
  syncTemplatesWithBackend()
    .then(() => refreshTemplatesAndFiscalYears())
    .catch(() => {});
  window.addEventListener('apmams:templates-updated', refreshTemplatesAndFiscalYears);
  window.addEventListener('apmams:fiscal-years-updated', refreshTemplatesAndFiscalYears);
});

onUnmounted(() => {
  window.removeEventListener('apmams:templates-updated', refreshTemplatesAndFiscalYears);
  window.removeEventListener('apmams:fiscal-years-updated', refreshTemplatesAndFiscalYears);
});

// Venue Reservations Inspection Modal (Section 9)
const isVenueReservationsModalOpen = ref(false);
const selectedVenueForInspection = ref<SystemDropdownOption | null>(null);

const handleInspectVenue = (opt: SystemDropdownOption) => {
  selectedVenueForInspection.value = opt;
  isVenueReservationsModalOpen.value = true;
};

const venueActivities = computed(() => {
  if (!selectedVenueForInspection.value) return [];
  const vLabel = selectedVenueForInspection.value.label;
  return props.activities.filter(a => {
    const v = a.designForm?.venue || a.venue;
    return areVenuesMatching(v, vLabel);
  });
});

const venueConflicts = computed(() => {
  if (!selectedVenueForInspection.value) return [];
  const vLabel = selectedVenueForInspection.value.label;
  const list: ConflictItem[] = [];
  for (const act of venueActivities.value) {
    const sum = getActivityConflictSummary(act, props.activities);
    if (sum.primaryConflict && areVenuesMatching(sum.primaryConflict.conflictingVenue, vLabel)) {
      list.push(sum.primaryConflict);
    }
  }
  return list;
});

const showFeedback = (type: 'success' | 'error' | 'info', text: string) => {
  feedbackMessage.value = { type, text };
  setTimeout(() => {
    if (feedbackMessage.value?.text === text) {
      feedbackMessage.value = null;
    }
  }, 4500);
};

// Summary Metrics (exclude internal system_setting rows managed in System Settings & Branding tab)
const totalOptionsCount = computed(() =>
  systemOptions.value.filter(o => o.category !== 'system_setting').length
);

// Filtered Options List
const filteredOptions = computed(() => {
  return systemOptions.value.filter(opt => {
    if (opt.category === 'system_setting') return false;
    // Category filter
    if (activeCategoryFilter.value !== 'ALL' && opt.category !== activeCategoryFilter.value) {
      return false;
    }
    // Status filter
    if (statusFilter.value === 'ACTIVE' && opt.isActive === false) {
      return false;
    }
    if (statusFilter.value === 'DEACTIVATED' && opt.isActive !== false) {
      return false;
    }
    // Search query
    const q = (searchQuery.value || '').trim().toLowerCase();
    if (q) {
      const matchLabel = (opt.label || '').toLowerCase().includes(q);
      const matchValue = (opt.value || '').toLowerCase().includes(q);
      const matchDesc = (opt.description || '').toLowerCase().includes(q);
      const matchCat = (opt.category || '').toLowerCase().includes(q);
      const matchParent = `${opt.metadata?.parentOrgId || ''} ${opt.metadata?.parentOrgAcronym || ''}`.toLowerCase().includes(q);
      if (!matchLabel && !matchValue && !matchDesc && !matchCat && !matchParent) {
        return false;
      }
    }
    return true;
  }).sort((a, b) => {
    if (a.category !== b.category) {
      return a.category.localeCompare(b.category);
    }
    return (a.order - b.order) || a.label.localeCompare(b.label);
  });
});

// Category lookup helper
const getCategoryConfig = (catKey: string): OptionCategoryConfig => {
  return OPTION_CATEGORIES.find(c => c.key === catKey) || {
    key: 'other' as SystemOptionCategory,
    name: catKey,
    description: 'System Configurable Option',
    badgeColor: 'bg-blue-50 text-blue-800 border-blue-200'
  };
};

// Usage calculation
const getUsage = (opt: SystemDropdownOption) => {
  return countOptionUsage(opt.category, opt.value, props.activities, props.organizations, opt.label);
};

// Actions
const handleToggleActive = async (opt: SystemDropdownOption) => {
  const willActivate = opt.isActive === false;
  try {
    const updated = await runWithActionLoading(
      {
        title: willActivate ? 'Activating Option...' : 'Deactivating Option...',
        itemName: opt.label,
        message: willActivate
          ? 'Activating option in the database. Please wait...'
          : 'Deactivating option in the database. Please wait...',
        tone: willActivate ? 'emerald' : 'rose'
      },
      () => toggleDropdownOptionActive(opt.id)
    );
    if (updated) {
      showFeedback('success', `Option "${opt.label}" is now ${updated.isActive ? 'Active' : 'Deactivated'}.`);
    }
  } catch (err: any) {
    showFeedback('error', err.message || 'Failed to update status.');
  }
};

const handleEdit = (opt: SystemDropdownOption) => {
  editingOption.value = opt;
  isAddModalOpen.value = true;
};

const handleDelete = async (opt: SystemDropdownOption) => {
  if (opt.isSystemProtected) {
    showFeedback('error', `Cannot delete "${opt.label}" because it is a protected system option.`);
    return;
  }

  const usage = getUsage(opt);
  if (usage.count > 0) {
    showFeedback(
      'error', 
      `"${opt.label}" is referenced by ${usage.count} record(s) and cannot be deleted. Deactivate it instead to preserve historical records.`
    );
    return;
  }

  if (!confirm(`Are you sure you want to permanently remove the option "${opt.label}"?`)) {
    return;
  }

  const res = await runWithActionLoading(
    {
      title: 'Deleting Option...',
      itemName: opt.label,
      message: 'Permanently removing option from the database. Please wait...',
      tone: 'rose'
    },
    () => deleteDropdownOption(opt.id, props.activities, props.organizations)
  );
  if (res.success) {
    showFeedback('success', `Removed option "${opt.label}".`);
  } else {
    showFeedback('error', res.message || 'Failed to delete option.');
  }
};

const getSortedCategoryOptions = (category: string) => {
  return systemOptions.value
    .filter(o => o.category === category)
    .sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label));
};

const isFirstInCategory = (opt: SystemDropdownOption): boolean => {
  const sameCat = getSortedCategoryOptions(opt.category);
  return sameCat.length > 0 && sameCat[0].id === opt.id;
};

const isLastInCategory = (opt: SystemDropdownOption): boolean => {
  const sameCat = getSortedCategoryOptions(opt.category);
  return sameCat.length > 0 && sameCat[sameCat.length - 1].id === opt.id;
};

const handleMoveUp = async (opt: SystemDropdownOption) => {
  const sameCat = getSortedCategoryOptions(opt.category);
  const idx = sameCat.findIndex(o => o.id === opt.id);
  if (idx > 0) {
    const temp = sameCat[idx];
    sameCat[idx] = sameCat[idx - 1];
    sameCat[idx - 1] = temp;

    try {
      await reorderDropdownOptions(opt.category, sameCat.map(o => o.id));
      showFeedback('info', `Moved "${opt.label}" up to position #${idx}.`);
    } catch (err: any) {
      showFeedback('error', err.message || 'Failed to reorder option.');
    }
  }
};

const handleMoveDown = async (opt: SystemDropdownOption) => {
  const sameCat = getSortedCategoryOptions(opt.category);
  const idx = sameCat.findIndex(o => o.id === opt.id);
  if (idx >= 0 && idx < sameCat.length - 1) {
    const temp = sameCat[idx];
    sameCat[idx] = sameCat[idx + 1];
    sameCat[idx + 1] = temp;

    try {
      await reorderDropdownOptions(opt.category, sameCat.map(o => o.id));
      showFeedback('info', `Moved "${opt.label}" down to position #${idx + 2}.`);
    } catch (err: any) {
      showFeedback('error', err.message || 'Failed to reorder option.');
    }
  }
};

const onModalClose = () => {
  isAddModalOpen.value = false;
  editingOption.value = null;
};

const onOptionSaved = (opt: SystemDropdownOption) => {
  showFeedback('success', `Successfully saved option "${opt.label}".`);
};

// Action Plan Template Maintenance Actions (DB-synced)
const getFiscalYearsUsingTemplate = (templateId: string): FiscalYear[] => {
  return fiscalYearsList.value.filter(fy => fy.templateId === templateId);
};

const handleSetDefaultTemplate = async (tpl: ActionPlanTemplate) => {
  if (tpl.isDefault) return;
  try {
    await runWithActionLoading(
      {
        title: 'Updating Default Template...',
        itemName: tpl.name,
        message: 'Saving the active system default Action Plan template to the database. Please wait...',
        tone: 'emerald'
      },
      async () => {
        await setDefaultTemplateInDb(tpl.id);
        refreshTemplatesAndFiscalYears();
      }
    );
    showFeedback('success', `"${tpl.name}" is now set as the active default Action Plan template.`);
  } catch (err: any) {
    showFeedback('error', err?.message || 'Failed to set default template.');
  }
};

const handlePublishTemplateFromOptions = async (tpl: ActionPlanTemplate) => {
  if (tpl.status === 'Published') return;
  try {
    await runWithActionLoading(
      {
        title: 'Publishing Template...',
        itemName: tpl.name,
        message: 'Publishing template so it can be assigned to fiscal years. Please wait...',
        tone: 'emerald'
      },
      async () => {
        await publishTemplateInDb(tpl.id);
        refreshTemplatesAndFiscalYears();
      }
    );
    showFeedback('success', `Published template "${tpl.name}".`);
  } catch (err: any) {
    showFeedback('error', err?.message || 'Failed to publish template.');
  }
};

const handleDuplicateTemplateFromOptions = async (tpl: ActionPlanTemplate) => {
  try {
    const copy = await runWithActionLoading(
      {
        title: 'Duplicating Template...',
        itemName: tpl.name,
        message: 'Creating an editable Draft copy of this template in the database. Please wait...',
        tone: 'blue'
      },
      async () => {
        const created = await duplicateTemplateInDb(tpl.id);
        refreshTemplatesAndFiscalYears();
        return created;
      }
    );
    if (copy) {
      showFeedback('success', `Duplicated "${tpl.name}" as "${copy.name}".`);
    }
  } catch (err: any) {
    showFeedback('error', err?.message || 'Failed to duplicate template.');
  }
};

const handleDeleteTemplateFromOptions = async (tpl: ActionPlanTemplate) => {
  if (tpl.isDefault) {
    showFeedback('error', 'Cannot delete the active default template. Set another template as default first.');
    return;
  }
  const assignedFys = getFiscalYearsUsingTemplate(tpl.id);
  if (assignedFys.length > 0) {
    showFeedback(
      'error',
      `Cannot delete "${tpl.name}" because it is assigned to ${assignedFys.map(f => f.name).join(', ')}. Switch those fiscal years to another template first.`
    );
    return;
  }
  if (actionPlanTemplates.value.length <= 1) {
    showFeedback('error', 'At least one Action Plan template must remain in the system.');
    return;
  }
  const ok = window.confirm(`Permanently delete template "${tpl.name}"? This cannot be undone.`);
  if (!ok) return;

  try {
    await runWithActionLoading(
      {
        title: 'Deleting Template...',
        itemName: tpl.name,
        message: 'Removing Action Plan template from the database. Please wait...',
        tone: 'rose'
      },
      async () => {
        await deleteTemplateFromDb(tpl.id);
        refreshTemplatesAndFiscalYears();
      }
    );
    showFeedback('info', `Deleted template "${tpl.name}".`);
  } catch (err: any) {
    showFeedback('error', err?.message || 'Failed to delete template.');
  }
};

const handleChangeFiscalYearTemplate = async (fy: FiscalYear, newTemplateId: string) => {
  if (!newTemplateId || fy.templateId === newTemplateId) return;
  const tpl = actionPlanTemplates.value.find(t => t.id === newTemplateId);
  try {
    await runWithActionLoading(
      {
        title: 'Updating Fiscal Year Template...',
        itemName: fy.name,
        message: `Assigning "${tpl?.name || newTemplateId}" to ${fy.name} in the database. Please wait...`,
        tone: 'blue'
      },
      async () => {
        await saveFiscalYearToDb({
          ...fy,
          templateId: newTemplateId,
          updatedAt: new Date().toISOString()
        });
        refreshTemplatesAndFiscalYears();
      }
    );
    showFeedback('success', `${fy.name} now uses template "${tpl?.name || newTemplateId}".`);
  } catch (err: any) {
    showFeedback('error', err?.message || 'Failed to update fiscal year template.');
    refreshTemplatesAndFiscalYears();
  }
};
const handleSaveInstitutionalSettings = async () => {
  const cleanCampus = (campusCodeInput.value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const cleanOrgPrefix = (orgRegPrefixInput.value || '').trim().toUpperCase().replace(/[^A-Z0-9\-]/g, '');
  const cleanDomain = (emailDomainInput.value || '').trim().replace(/^@+/, '').toLowerCase();

  if (!cleanCampus) {
    showFeedback('error', 'Campus / Document Prefix cannot be empty (e.g., MSUN).');
    return;
  }
  if (!cleanOrgPrefix) {
    showFeedback('error', 'Organization Registration Prefix cannot be empty (e.g., MSUN-SO).');
    return;
  }
  if (!cleanDomain || !cleanDomain.includes('.')) {
    showFeedback('error', 'Please enter a valid institutional email domain (e.g., msunaawan.edu.ph).');
    return;
  }

  try {
    await runWithActionLoading(
      {
        title: 'Saving Institutional Settings...',
        itemName: cleanCampus,
        message: 'Updating institutional prefixes and email domain in the database. Please wait...',
        tone: 'emerald'
      },
      async () => {
        await saveSystemSetting(
          'opt_set_campus_code',
          'campus_code',
          cleanCampus,
          'Institutional prefix used in DAD & ACRPT control numbers'
        );
        await saveSystemSetting(
          'opt_set_org_reg_prefix',
          'org_reg_prefix',
          cleanOrgPrefix,
          'Registration prefix for student organizations'
        );
        await saveSystemSetting(
          'opt_set_email_domain',
          'email_domain',
          cleanDomain,
          'Institutional email domain for auto-generated accounts and documents'
        );
        syncSettingsInputs();
      }
    );
    showFeedback('success', 'Institutional settings saved and applied across forms and documents.');
  } catch (err: any) {
    showFeedback('error', err?.message || 'Failed to save institutional settings.');
  }
};

const handleUploadDocumentBanner = async (e: Event, kind: 'header' | 'footer') => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;

  if (!file.type.startsWith('image/')) {
    showFeedback('error', 'Please select a PNG, JPG, or WebP image file.');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showFeedback('error', 'Letterhead image must be 5 MB or smaller.');
    return;
  }

  const labelText = kind === 'header' ? 'Document Header Banner' : 'Document Footer Banner';
  try {
    await runWithActionLoading(
      {
        title: `Uploading ${labelText}...`,
        itemName: file.name,
        message: 'Uploading letterhead image to storage and syncing to the database. Please wait...',
        tone: 'blue'
      },
      async () => {
        const uploaded = await uploadStoredFile(file, {
          scope: 'organization',
          orgId: 'SYSTEM_BRANDING'
        });
        await saveSystemSetting(
          kind === 'header' ? 'opt_set_doc_header' : 'opt_set_doc_footer',
          kind === 'header' ? 'document_header_url' : 'document_footer_url',
          uploaded.fileUrl,
          kind === 'header'
            ? 'Official document letterhead header image for DAD, ACRPT, and PDF/DOCX exports'
            : 'Official document letterhead footer image for DAD, ACRPT, and PDF/DOCX exports'
        );
      }
    );
    showFeedback('success', `Updated ${labelText}. All DAD & ACRPT previews and exports now use the new image.`);
  } catch (err: any) {
    showFeedback('error', err?.message || `Failed to upload ${labelText}.`);
  }
};

const handleResetDocumentBanner = async (kind: 'header' | 'footer') => {
  const defaultPath = kind === 'header' ? '/msun-header.png' : '/msun-footer.png';
  const labelText = kind === 'header' ? 'Document Header Banner' : 'Document Footer Banner';
  try {
    await runWithActionLoading(
      {
        title: `Resetting ${labelText}...`,
        itemName: 'Default MSUN Letterhead',
        message: 'Restoring the default letterhead image in the database. Please wait...',
        tone: 'blue'
      },
      async () => {
        await saveSystemSetting(
          kind === 'header' ? 'opt_set_doc_header' : 'opt_set_doc_footer',
          kind === 'header' ? 'document_header_url' : 'document_footer_url',
          defaultPath,
          kind === 'header'
            ? 'Official document letterhead header image for DAD, ACRPT, and PDF/DOCX exports'
            : 'Official document letterhead footer image for DAD, ACRPT, and PDF/DOCX exports'
        );
      }
    );
    showFeedback('info', `Restored default ${labelText}.`);
  } catch (err: any) {
    showFeedback('error', err?.message || `Failed to reset ${labelText}.`);
  }
};
</script>

<template>
  <div class="space-y-6">
    <!-- Top Header Banner -->
    <div class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6">
      <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div class="flex items-center gap-2 mb-1">
            <span class="text-xs font-bold text-blue-700 bg-blue-50 px-2.5 py-0.5 rounded-md border border-blue-200">
              System Administration
            </span>
          </div>
          <h2 class="page-title flex items-center gap-2">
            <span>Options Management</span>
            <span
              class="info-cue"
              title="Centralized database-driven configuration for all options, choices, and selection lists across the university system."
            >
              <Info class="w-3.5 h-3.5" />
            </span>
          </h2>
        </div>

        <!-- Primary Action CTA -->
        <div class="flex items-center gap-3 shrink-0">
          <button
            v-if="activeManagerSection === 'options'"
            type="button"
            @click="editingOption = null; isAddModalOpen = true"
            class="btn-primary flex items-center gap-2 cursor-pointer shadow-sm active:scale-95 transition-transform"
          >
            <Plus class="w-4 h-4" />
            <span>Add New Option</span>
          </button>
          <button
            v-else-if="activeManagerSection === 'templates'"
            type="button"
            @click="emit('openTemplateBuilder')"
            class="btn-primary flex items-center gap-2 cursor-pointer shadow-sm active:scale-95 transition-transform"
          >
            <ExternalLink class="w-4 h-4" />
            <span>Open Template Builder</span>
          </button>
          <button
            v-else
            type="button"
            @click="handleSaveInstitutionalSettings"
            class="btn-primary flex items-center gap-2 cursor-pointer shadow-sm active:scale-95 transition-transform"
          >
            <Save class="w-4 h-4" />
            <span>Save Settings</span>
          </button>
        </div>
      </div>

      <!-- Section Switcher: Dropdown Options vs Action Plan Templates vs System Settings -->
      <div class="mt-4 pt-4 border-t border-slate-100 flex flex-wrap items-center gap-2">
        <button
          type="button"
          @click="activeManagerSection = 'options'"
          class="px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer"
          :class="activeManagerSection === 'options'
            ? 'bg-blue-600 text-white shadow-xs'
            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'"
        >
          <Sliders class="w-3.5 h-3.5" />
          <span>Dropdown Options</span>
          <span
            class="text-[10px] px-1.5 py-0.5 rounded-md"
            :class="activeManagerSection === 'options' ? 'bg-white/20 text-white' : 'bg-white text-slate-600'"
          >
            {{ totalOptionsCount }}
          </span>
        </button>

        <button
          type="button"
          @click="activeManagerSection = 'templates'"
          class="px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer"
          :class="activeManagerSection === 'templates'
            ? 'bg-blue-600 text-white shadow-xs'
            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'"
        >
          <FileSpreadsheet class="w-3.5 h-3.5" />
          <span>Action Plan Templates</span>
          <span
            class="text-[10px] px-1.5 py-0.5 rounded-md"
            :class="activeManagerSection === 'templates' ? 'bg-white/20 text-white' : 'bg-white text-slate-600'"
          >
            {{ actionPlanTemplates.length }}
          </span>
        </button>

        <button
          type="button"
          @click="activeManagerSection = 'settings'; syncSettingsInputs()"
          class="px-3.5 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer"
          :class="activeManagerSection === 'settings'
            ? 'bg-blue-600 text-white shadow-xs'
            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'"
        >
          <Globe class="w-3.5 h-3.5" />
          <span>System Settings & Branding</span>
        </button>
      </div>
    </div>

    <!-- Database Offline Warning Banner -->
    <div v-if="!isOptionsBackendSynced" class="p-3.5 rounded-2xl border bg-amber-50 border-amber-200 text-amber-900 text-xs font-bold flex items-center gap-2.5">
      <AlertTriangle class="w-4 h-4 text-amber-600 shrink-0" />
      <span>
        Shared database offline (HTTP 503): option changes are currently cached in this browser only and will not appear on other devices until PostgreSQL / Supabase environment variables are configured in Vercel.
      </span>
    </div>

    <!-- Alert / Feedback Notification -->
    <div
      v-if="feedbackMessage"
      class="p-3.5 rounded-2xl border text-xs font-bold flex items-center justify-between animate-in fade-in slide-in-from-top-2"
      :class="{
        'bg-emerald-50 border-emerald-200 text-emerald-800': feedbackMessage.type === 'success',
        'bg-rose-50 border-rose-200 text-rose-800': feedbackMessage.type === 'error',
        'bg-blue-50 border-blue-200 text-blue-800': feedbackMessage.type === 'info'
      }"
    >
      <div class="flex items-center gap-2">
        <CheckCircle2 v-if="feedbackMessage.type === 'success'" class="w-4 h-4 text-emerald-600 shrink-0" />
        <AlertTriangle v-else-if="feedbackMessage.type === 'error'" class="w-4 h-4 text-rose-600 shrink-0" />
        <Info v-else class="w-4 h-4 text-blue-600 shrink-0" />
        <span>{{ feedbackMessage.text }}</span>
      </div>
      <button @click="feedbackMessage = null" class="text-slate-400 hover:text-slate-700 cursor-pointer">
        <X class="w-4 h-4" />
      </button>
    </div>

    <template v-if="activeManagerSection === 'options'">
    <!-- Category Filter Pills Bar -->
    <div class="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs space-y-2.5">
      <div class="flex items-center justify-between px-1">
        <span class="text-xs font-bold text-slate-700 uppercase tracking-wider">Select Category:</span>
        <span class="text-[11px] text-slate-400">{{ filteredOptions.length }} options shown</span>
      </div>

      <div class="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-thin">
        <button
          type="button"
          @click="activeCategoryFilter = 'ALL'"
          class="px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer shrink-0"
          :class="activeCategoryFilter === 'ALL' ? 'bg-blue-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'"
        >
          All Categories ({{ totalOptionsCount }})
        </button>

        <button
          v-for="cat in OPTION_CATEGORIES"
          :key="cat.key"
          type="button"
          @click="activeCategoryFilter = cat.key"
          class="px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer shrink-0 flex items-center gap-1.5"
          :class="activeCategoryFilter === cat.key ? 'bg-blue-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'"
        >
          <span>{{ cat.name }}</span>
          <span class="text-[10px] opacity-75">({{ systemOptions.filter(o => o.category === cat.key).length }})</span>
        </button>
      </div>
    </div>

    <!-- Filter & Search Toolbar -->
    <div class="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs flex flex-col sm:flex-row items-center justify-between gap-3">
        <!-- Search Input (Expanded/Stretched to fill available space consistent with other views) -->
        <div class="relative flex-1 w-full">
          <Search class="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            v-model="searchQuery"
            placeholder="Search option name or description..."
            class="w-full pl-10 pr-9 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
          />
          <button
            v-if="searchQuery"
            type="button"
            @click="searchQuery = ''"
            aria-label="Clear search"
            class="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-200/60 transition cursor-pointer"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>

        <!-- Status Filter Selector -->
        <div class="flex items-center gap-2 w-full sm:w-auto justify-end shrink-0">
          <span class="text-xs font-bold text-slate-500">Status:</span>
          <div class="inline-flex bg-slate-100 p-1 rounded-xl text-xs font-bold text-slate-600">
            <button
              type="button"
              @click="statusFilter = 'ALL'"
              class="px-2.5 py-1 rounded-lg transition cursor-pointer"
              :class="statusFilter === 'ALL' ? 'bg-white text-slate-900 shadow-2xs' : 'hover:text-slate-900'"
            >
              All
            </button>
            <button
              type="button"
              @click="statusFilter = 'ACTIVE'"
              class="px-2.5 py-1 rounded-lg transition cursor-pointer"
              :class="statusFilter === 'ACTIVE' ? 'bg-white text-emerald-700 shadow-2xs' : 'hover:text-slate-900'"
            >
              Active
            </button>
            <button
              type="button"
              @click="statusFilter = 'DEACTIVATED'"
              class="px-2.5 py-1 rounded-lg transition cursor-pointer"
              :class="statusFilter === 'DEACTIVATED' ? 'bg-white text-slate-700 shadow-2xs' : 'hover:text-slate-900'"
            >
              Deactivated
            </button>
          </div>
        </div>
      </div>

      <!-- Options Table -->
      <div class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
        <div class="overflow-x-auto">
          <table class="w-full min-w-[960px] table-fixed text-left text-xs">
            <thead class="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[11px]">
              <tr>
                <th class="py-3 px-3 w-[76px] text-center">Order</th>
                <th class="py-3 px-4">Option Name &amp; Label</th>
                <th class="py-3 px-3 w-[196px]">Category</th>
                <th class="py-3 px-3 w-[172px]">Usage in Records</th>
                <th class="py-3 px-3 w-[128px] text-center">Status</th>
                <th class="py-3 px-4 w-[156px] text-right">Actions</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr 
                v-for="opt in filteredOptions" 
                :key="opt.id" 
                class="hover:bg-slate-50/80 transition-colors"
                :class="{ 'opacity-60 bg-slate-50/40': opt.isActive === false }"
              >
                <!-- Order & Move Buttons -->
                <td class="py-3 px-3 text-center">
                  <div class="flex items-center justify-center gap-1 font-mono font-bold text-slate-700">
                    <div class="flex flex-col gap-0.5">
                      <button
                        type="button"
                        @click="handleMoveUp(opt)"
                        :disabled="isFirstInCategory(opt)"
                        title="Move Up"
                        class="p-0.5 text-slate-400 hover:text-blue-600 hover:bg-slate-100 rounded disabled:opacity-20 disabled:hover:bg-transparent disabled:cursor-not-allowed cursor-pointer transition-colors"
                      >
                        <ArrowUp class="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        @click="handleMoveDown(opt)"
                        :disabled="isLastInCategory(opt)"
                        title="Move Down"
                        class="p-0.5 text-slate-400 hover:text-blue-600 hover:bg-slate-100 rounded disabled:opacity-20 disabled:hover:bg-transparent disabled:cursor-not-allowed cursor-pointer transition-colors"
                      >
                        <ArrowDown class="w-3 h-3" />
                      </button>
                    </div>
                    <span>{{ opt.order }}</span>
                  </div>
                </td>

                <!-- Option Label -->
                <td class="py-3 px-4">
                  <div class="flex items-center gap-2 min-w-0 flex-wrap">
                    <span class="font-extrabold text-slate-900 text-xs truncate" :title="opt.label">{{ opt.label }}</span>
                    <span
                      v-if="opt.category === 'sub_organization' && (opt.metadata?.parentOrgAcronym || opt.metadata?.parentOrgId)"
                      class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 inline-flex items-center gap-1 shrink-0"
                    >
                      <Building2 class="w-3 h-3 text-indigo-600" />
                      <span>Parent: {{ opt.metadata?.parentOrgAcronym || opt.metadata?.parentOrgId }}</span>
                    </span>
                    <span 
                      v-if="opt.isSystemProtected" 
                      title="System protected option" 
                      class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 inline-flex items-center gap-1 shrink-0"
                    >
                      <ShieldCheck class="w-3 h-3 text-amber-600" />
                      <span>Protected</span>
                    </span>
                  </div>
                  <div v-if="opt.description" class="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1 min-w-0" :title="opt.description">
                    <Info class="w-3 h-3 text-slate-400 shrink-0" />
                    <span class="truncate">{{ opt.description }}</span>
                  </div>
                </td>

                <!-- Category Badge -->
                <td class="py-3 px-3">
                  <span 
                    class="w-[172px] px-2.5 py-1 rounded-lg text-[11px] font-bold border inline-flex items-center justify-center whitespace-nowrap truncate"
                    :class="getCategoryConfig(opt.category).badgeColor"
                    :title="getCategoryConfig(opt.category).name"
                  >
                    {{ getCategoryConfig(opt.category).name }}
                  </span>
                </td>

                <!-- Usage in Records -->
                <td class="py-3 px-3">
                  <span
                    class="w-[148px] px-2.5 py-1 rounded-lg text-[11px] font-bold border inline-flex items-center justify-center whitespace-nowrap"
                    :class="getUsage(opt).count > 0
                      ? 'bg-blue-50 text-blue-800 border-blue-200'
                      : 'bg-slate-50 text-slate-500 border-slate-200'"
                  >
                    {{ getUsage(opt).count > 0 ? `Used in ${getUsage(opt).count} record(s)` : 'Unused (0 records)' }}
                  </span>
                </td>

                <!-- Status Badge -->
                <td class="py-3 px-3 text-center">
                  <button
                    type="button"
                    @click="handleToggleActive(opt)"
                    title="Click to toggle Active / Deactivated"
                    class="w-[104px] px-2.5 py-1 rounded-full text-[11px] font-bold transition inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                    :class="opt.isActive !== false ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200' : 'bg-slate-200 text-slate-700 hover:bg-slate-300'"
                  >
                    <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="opt.isActive !== false ? 'bg-emerald-600' : 'bg-slate-500'"></span>
                    <span>{{ opt.isActive !== false ? 'Active' : 'Deactivated' }}</span>
                  </button>
                </td>

                <!-- Actions -->
                <td class="py-3 px-4 text-right">
                  <div class="flex items-center justify-end gap-1.5">
                    <!-- Venue Reservations & Conflicts Inspection Button (Section 9) -->
                    <button
                      v-if="opt.category === 'venue'"
                      type="button"
                      @click="handleInspectVenue(opt)"
                      title="View Venue Reservations & Unresolved Conflicts"
                      class="p-1.5 text-blue-700 hover:bg-blue-50 border border-blue-200 rounded-lg transition cursor-pointer"
                    >
                      <Building2 class="w-3.5 h-3.5" />
                    </button>

                    <!-- Edit Button -->
                    <button
                      type="button"
                      @click="handleEdit(opt)"
                      title="Edit Option"
                      class="p-1.5 text-blue-700 hover:bg-blue-50 border border-blue-200 rounded-lg transition cursor-pointer"
                    >
                      <Edit3 class="w-3.5 h-3.5" />
                    </button>

                    <!-- Toggle Deactivate Button -->
                    <button
                      type="button"
                      @click="handleToggleActive(opt)"
                      :title="opt.isActive !== false ? 'Deactivate Option' : 'Reactivate Option'"
                      class="p-1.5 text-slate-600 hover:bg-slate-100 border border-slate-200 rounded-lg transition cursor-pointer"
                    >
                      <RotateCcw v-if="opt.isActive === false" class="w-3.5 h-3.5 text-emerald-600" />
                      <X v-else class="w-3.5 h-3.5" />
                    </button>

                    <!-- Delete Button (Only for unused & non-protected options) -->
                    <button
                      type="button"
                      @click="handleDelete(opt)"
                      :disabled="opt.isSystemProtected || getUsage(opt).count > 0"
                      :title="
                        opt.isSystemProtected 
                          ? 'Protected system option cannot be deleted' 
                          : (getUsage(opt).count > 0 
                              ? `Referenced by ${getUsage(opt).count} records. Deactivate instead to preserve historical data.` 
                              : 'Permanently Remove Option')
                      "
                      class="p-1.5 rounded-lg border transition cursor-pointer"
                      :class="
                        (opt.isSystemProtected || getUsage(opt).count > 0)
                          ? 'text-slate-300 border-slate-100 cursor-not-allowed opacity-50'
                          : 'text-rose-600 hover:bg-rose-50 border-rose-200 hover:border-rose-300'
                      "
                    >
                      <Trash2 class="w-3.5 h-3.5" />
                    </button>
                  </div>
                </td>
              </tr>

              <!-- Empty State -->
              <tr v-if="filteredOptions.length === 0">
                <td colspan="6" class="py-12 text-center text-slate-400">
                  <Sliders class="w-8 h-8 mx-auto mb-2 text-slate-300" />
                  <p class="font-bold text-slate-600 text-sm">No options found</p>
                  <p class="text-xs text-slate-400 mt-0.5">Try adjusting your category filter or search keywords.</p>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>

    <!-- Action Plan Templates Management Section (DB-Synced Future-Proof Configuration) -->
    <template v-else-if="activeManagerSection === 'templates'">
      <div class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
        <div class="px-5 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-50/70">
          <div>
            <h3 class="text-sm font-bold text-slate-900 flex items-center gap-2">
              <FileSpreadsheet class="w-4 h-4 text-blue-600" />
              <span>Stored Action Plan Templates</span>
            </h3>
            <p class="text-xs text-slate-500 mt-0.5">
              All templates are stored in PostgreSQL. Switch the active default template or customize columns anytime for long-term maintenance.
            </p>
          </div>
          <span class="text-[11px] font-bold text-slate-500 shrink-0">
            {{ actionPlanTemplates.length }} template{{ actionPlanTemplates.length === 1 ? '' : 's' }} in DB
          </span>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full text-left border-collapse">
            <thead>
              <tr class="bg-slate-50 border-b border-slate-200 text-[11px] font-extrabold text-slate-500 uppercase tracking-wider">
                <th class="py-3 px-5">Template</th>
                <th class="py-3 px-4">Status</th>
                <th class="py-3 px-4">Columns</th>
                <th class="py-3 px-4">Assigned Fiscal Years</th>
                <th class="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100 text-xs">
              <tr
                v-for="tpl in actionPlanTemplates"
                :key="tpl.id"
                class="hover:bg-slate-50/80 transition-colors"
              >
                <td class="py-3.5 px-5">
                  <div class="flex items-start gap-3">
                    <span
                      class="w-4 h-4 rounded-md border border-slate-300 shrink-0 mt-0.5"
                      :style="{ backgroundColor: tpl.headerColor || '#800000' }"
                      :title="`Header Color: ${tpl.headerColor || '#800000'}`"
                    ></span>
                    <div class="min-w-0">
                      <div class="flex items-center gap-2 flex-wrap">
                        <span class="font-bold text-slate-900">{{ tpl.name }}</span>
                        <span
                          v-if="tpl.isDefault"
                          class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-300"
                        >
                          <Star class="w-3 h-3 fill-amber-500 text-amber-600" />
                          Default
                        </span>
                      </div>
                      <p v-if="tpl.description" class="text-[11px] text-slate-500 mt-0.5 line-clamp-1">
                        {{ tpl.description }}
                      </p>
                      <span class="text-[10px] text-slate-400 font-mono">
                        {{ tpl.id }} · v{{ tpl.version || 1 }}
                      </span>
                    </div>
                  </div>
                </td>

                <td class="py-3.5 px-4">
                  <span
                    class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold border"
                    :class="tpl.status === 'Published'
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-amber-50 text-amber-700 border-amber-200'"
                  >
                    {{ tpl.status || 'Draft' }}
                  </span>
                </td>

                <td class="py-3.5 px-4 font-semibold text-slate-700">
                  {{ tpl.columns?.length || 0 }} columns
                </td>

                <td class="py-3.5 px-4">
                  <div v-if="getFiscalYearsUsingTemplate(tpl.id).length > 0" class="flex flex-wrap gap-1">
                    <span
                      v-for="fy in getFiscalYearsUsingTemplate(tpl.id)"
                      :key="fy.id"
                      class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200"
                    >
                      {{ fy.name }}
                    </span>
                  </div>
                  <span v-else class="text-[11px] text-slate-400">None assigned</span>
                </td>

                <td class="py-3.5 px-5">
                  <div class="flex items-center justify-end gap-1.5 flex-wrap">
                    <button
                      v-if="!tpl.isDefault"
                      type="button"
                      @click="handleSetDefaultTemplate(tpl)"
                      class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 transition flex items-center gap-1 cursor-pointer"
                      title="Make this the active default system template"
                    >
                      <Star class="w-3 h-3 text-amber-600" />
                      <span>Set Default</span>
                    </button>

                    <button
                      v-if="tpl.status !== 'Published'"
                      type="button"
                      @click="handlePublishTemplateFromOptions(tpl)"
                      class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 transition flex items-center gap-1 cursor-pointer"
                      title="Publish this Draft template"
                    >
                      <ShieldCheck class="w-3 h-3" />
                      <span>Publish</span>
                    </button>

                    <button
                      type="button"
                      @click="emit('openTemplateBuilder', tpl.id)"
                      class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 transition flex items-center gap-1 cursor-pointer"
                      title="Edit columns, headers, and styling in Template Builder"
                    >
                      <Edit3 class="w-3 h-3" />
                      <span>Customize</span>
                    </button>

                    <button
                      type="button"
                      @click="handleDuplicateTemplateFromOptions(tpl)"
                      class="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 transition cursor-pointer"
                      title="Duplicate Template"
                    >
                      <Copy class="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      @click="handleDeleteTemplateFromOptions(tpl)"
                      :disabled="tpl.isDefault || getFiscalYearsUsingTemplate(tpl.id).length > 0 || actionPlanTemplates.length <= 1"
                      class="p-1.5 rounded-lg border transition cursor-pointer"
                      :class="(tpl.isDefault || getFiscalYearsUsingTemplate(tpl.id).length > 0 || actionPlanTemplates.length <= 1)
                        ? 'text-slate-300 border-slate-100 cursor-not-allowed opacity-50'
                        : 'text-rose-600 hover:bg-rose-50 border-rose-200'"
                      :title="tpl.isDefault
                        ? 'Set another template as default before deleting'
                        : (getFiscalYearsUsingTemplate(tpl.id).length > 0
                          ? 'Reassign fiscal years using this template before deleting'
                          : 'Delete Template')"
                    >
                      <Trash2 class="w-3.5 h-3.5" />
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Fiscal Year Template Assignment Card -->
      <div class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
        <div class="px-5 py-4 border-b border-slate-100 bg-slate-50/70">
          <h3 class="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Calendar class="w-4 h-4 text-blue-600" />
            <span>Fiscal Year Template Assignment</span>
          </h3>
          <p class="text-xs text-slate-500 mt-0.5">
            Switch which Action Plan template any Fiscal Year uses without touching code. Changes sync immediately to PostgreSQL.
          </p>
        </div>

        <div class="divide-y divide-slate-100">
          <div
            v-for="fy in fiscalYearsList"
            :key="fy.id"
            class="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
          >
            <div class="flex items-center gap-3 min-w-0">
              <span class="font-bold text-slate-900 text-sm">{{ fy.name }}</span>
              <span
                class="px-2 py-0.5 rounded-full text-[10px] font-bold border"
                :class="fy.status === 'Open'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : 'bg-slate-100 text-slate-600 border-slate-200'"
              >
                {{ fy.status }}
              </span>
              <span class="text-[11px] text-slate-400 hidden md:inline">
                {{ fy.startDate }} → {{ fy.endDate }}
              </span>
            </div>

            <div class="flex items-center gap-2 shrink-0">
              <label class="text-[11px] font-bold text-slate-500">Template:</label>
              <select
                :value="fy.templateId || actionPlanTemplates.find(t => t.isDefault)?.id || 'TEMPLATE-MSUN-DEFAULT'"
                @change="handleChangeFiscalYearTemplate(fy, ($event.target as HTMLSelectElement).value)"
                class="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-50 border border-slate-200 text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer"
              >
                <option
                  v-for="tpl in actionPlanTemplates"
                  :key="tpl.id"
                  :value="tpl.id"
                >
                  {{ tpl.name }} ({{ tpl.status }}){{ tpl.isDefault ? ' ★ Default' : '' }}
                </option>
              </select>
            </div>
          </div>

          <div v-if="fiscalYearsList.length === 0" class="py-10 text-center text-xs text-slate-400">
            No fiscal years configured yet.
          </div>
        </div>
      </div>
    </template>

    <!-- System Settings & Document Branding Section -->
    <template v-else>
      <!-- Card 1: Institutional Identifiers & Email Domain -->
      <div class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
        <div class="px-5 py-4 border-b border-slate-100 bg-slate-50/70">
          <h3 class="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Globe class="w-4 h-4 text-blue-600" />
            <span>Institutional Identifiers & Email Domain</span>
          </h3>
          <p class="text-xs text-slate-500 mt-0.5">
            Configure campus prefixes and email domains used in auto-generated accounts, organization registration numbers, and DAD / ACRPT control numbers.
          </p>
        </div>

        <div class="p-5 grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1.5">Campus / Document Prefix</label>
            <input
              v-model="campusCodeInput"
              type="text"
              maxlength="16"
              placeholder="e.g., MSUN"
              class="w-full px-3.5 py-2 text-xs font-bold uppercase bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
            />
            <p class="text-[11px] text-slate-500 mt-1.5 font-mono">
              Preview: {{ (campusCodeInput || 'MSUN').toUpperCase() }}-CBIT-DAD-001-{{ currentYearPreview }}-REV01
            </p>
          </div>

          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1.5">Org Registration Prefix</label>
            <input
              v-model="orgRegPrefixInput"
              type="text"
              maxlength="24"
              placeholder="e.g., MSUN-SO"
              class="w-full px-3.5 py-2 text-xs font-bold uppercase bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
            />
            <p class="text-[11px] text-slate-500 mt-1.5 font-mono">
              Preview: {{ (orgRegPrefixInput || 'MSUN-SO').toUpperCase() }}-{{ currentYearPreview }}-001
            </p>
          </div>

          <div>
            <label class="block text-xs font-bold text-slate-700 mb-1.5">Institutional Email Domain</label>
            <input
              v-model="emailDomainInput"
              type="text"
              maxlength="80"
              placeholder="e.g., msunaawan.edu.ph"
              class="w-full px-3.5 py-2 text-xs font-bold lowercase bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
            />
            <p class="text-[11px] text-slate-500 mt-1.5 font-mono">
              Preview: firstname.lastname@{{ (emailDomainInput || 'msunaawan.edu.ph').replace(/^@+/, '').toLowerCase() }}
            </p>
          </div>
        </div>

        <div class="px-5 py-3.5 bg-slate-50/70 border-t border-slate-100 flex items-center justify-end">
          <button
            type="button"
            @click="handleSaveInstitutionalSettings"
            class="btn-primary btn-sm flex items-center gap-1.5 cursor-pointer"
          >
            <Save class="w-3.5 h-3.5" />
            <span>Save Institutional Settings</span>
          </button>
        </div>
      </div>

      <!-- Card 2: Official Document Letterhead (Header & Footer Images) -->
      <div class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
        <div class="px-5 py-4 border-b border-slate-100 bg-slate-50/70">
          <h3 class="text-sm font-bold text-slate-900 flex items-center gap-2">
            <ImageIcon class="w-4 h-4 text-blue-600" />
            <span>Official Document Letterhead (Header & Footer)</span>
          </h3>
          <p class="text-xs text-slate-500 mt-0.5">
            Upload updated ISO / university letterhead banner images anytime. All DAD and ACRPT previews, PDF, HTML, and Word (.docx) exports automatically reflect these banners.
          </p>
        </div>

        <div class="p-5 grid grid-cols-1 lg:grid-cols-2 gap-6">
          <!-- Header Banner -->
          <div class="border border-slate-200 rounded-2xl p-4 space-y-3 bg-slate-50/50">
            <div class="flex items-center justify-between gap-2">
              <div>
                <h4 class="text-xs font-extrabold text-slate-900 uppercase tracking-wider">Document Header Banner</h4>
                <p class="text-[11px] text-slate-500">Top banner on official DAD & ACRPT pages</p>
              </div>
              <span
                class="px-2 py-0.5 rounded-full text-[10px] font-bold border"
                :class="isCustomHeaderImage ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-slate-100 text-slate-600 border-slate-200'"
              >
                {{ isCustomHeaderImage ? 'Custom Uploaded' : 'Default MSUN' }}
              </span>
            </div>

            <div class="bg-white border border-slate-200 rounded-xl p-2 flex items-center justify-center min-h-[88px] overflow-hidden">
              <img :src="currentHeaderPreviewUrl" alt="Document Header Preview" class="max-h-24 w-auto object-contain" />
            </div>

            <div class="flex items-center gap-2 flex-wrap">
              <input
                ref="headerFileInputRef"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                class="hidden"
                @change="(e) => handleUploadDocumentBanner(e, 'header')"
              />
              <button
                type="button"
                @click="headerFileInputRef?.click()"
                class="btn-secondary btn-sm flex items-center gap-1.5 cursor-pointer"
              >
                <Upload class="w-3.5 h-3.5" />
                <span>Upload New Header</span>
              </button>
              <button
                v-if="isCustomHeaderImage"
                type="button"
                @click="handleResetDocumentBanner('header')"
                class="px-3 py-1.5 text-xs font-bold rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 transition flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw class="w-3.5 h-3.5" />
                <span>Reset Default</span>
              </button>
            </div>
          </div>

          <!-- Footer Banner -->
          <div class="border border-slate-200 rounded-2xl p-4 space-y-3 bg-slate-50/50">
            <div class="flex items-center justify-between gap-2">
              <div>
                <h4 class="text-xs font-extrabold text-slate-900 uppercase tracking-wider">Document Footer Banner</h4>
                <p class="text-[11px] text-slate-500">Bottom banner on official DAD & ACRPT pages</p>
              </div>
              <span
                class="px-2 py-0.5 rounded-full text-[10px] font-bold border"
                :class="isCustomFooterImage ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-slate-100 text-slate-600 border-slate-200'"
              >
                {{ isCustomFooterImage ? 'Custom Uploaded' : 'Default MSUN' }}
              </span>
            </div>

            <div class="bg-white border border-slate-200 rounded-xl p-2 flex items-center justify-center min-h-[88px] overflow-hidden">
              <img :src="currentFooterPreviewUrl" alt="Document Footer Preview" class="max-h-24 w-auto object-contain" />
            </div>

            <div class="flex items-center gap-2 flex-wrap">
              <input
                ref="footerFileInputRef"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                class="hidden"
                @change="(e) => handleUploadDocumentBanner(e, 'footer')"
              />
              <button
                type="button"
                @click="footerFileInputRef?.click()"
                class="btn-secondary btn-sm flex items-center gap-1.5 cursor-pointer"
              >
                <Upload class="w-3.5 h-3.5" />
                <span>Upload New Footer</span>
              </button>
              <button
                v-if="isCustomFooterImage"
                type="button"
                @click="handleResetDocumentBanner('footer')"
                class="px-3 py-1.5 text-xs font-bold rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 transition flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw class="w-3.5 h-3.5" />
                <span>Reset Default</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- Add / Edit Option Modal -->
    <AddOptionModal
      :is-open="isAddModalOpen"
      :category="activeCategoryFilter !== 'ALL' ? activeCategoryFilter : undefined"
      :edit-option="editingOption"
      :organizations="props.organizations"
      @close="onModalClose"
      @saved="onOptionSaved"
    />

    <!-- Venue Schedule & Conflicts Inspection Modal (Section 9) -->
    <div
      v-if="isVenueReservationsModalOpen && selectedVenueForInspection"
      class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150"
      @click.self="isVenueReservationsModalOpen = false"
    >
      <div class="bg-white rounded-3xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-200 space-y-4 max-h-[90vh] flex flex-col">
        <!-- Header -->
        <div class="flex items-center justify-between pb-3 border-b border-slate-100 shrink-0">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 flex items-center justify-center shrink-0">
              <Building2 class="w-5 h-5 text-blue-700" />
            </div>
            <div>
              <h3 class="text-base font-bold text-slate-900">
                Venue Management: {{ selectedVenueForInspection.label }}
              </h3>
              <p class="text-xs text-slate-500">
                System Administrator Reservations & Conflict Audit
              </p>
            </div>
          </div>
          <button 
            @click="isVenueReservationsModalOpen = false"
            class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X class="w-5 h-5" />
          </button>
        </div>

        <div class="flex-1 overflow-y-auto space-y-4 pr-1">
          <!-- Venue Details Summary -->
          <div class="bg-slate-50 p-3.5 rounded-2xl border border-slate-200 grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
            <div>
              <span class="text-slate-500 block">Identifier:</span>
              <strong class="text-slate-900">{{ selectedVenueForInspection.id }}</strong>
            </div>
            <div>
              <span class="text-slate-500 block">Status:</span>
              <span 
                class="font-bold text-xs"
                :class="selectedVenueForInspection.isActive !== false ? 'text-emerald-700' : 'text-slate-500'"
              >
                {{ selectedVenueForInspection.isActive !== false ? 'Active & Available' : 'Deactivated' }}
              </span>
            </div>
            <div>
              <span class="text-slate-500 block">Active Bookings:</span>
              <strong class="text-blue-700">{{ venueActivities.length }} Activity Record(s)</strong>
            </div>
          </div>

          <!-- Unresolved Conflicts Section -->
          <div v-if="venueConflicts.length > 0" class="space-y-2">
            <div class="flex items-center gap-1.5 text-xs font-black text-red-900">
              <AlertTriangle class="w-4 h-4 text-red-600" />
              <span>Unresolved Scheduling Conflicts Detected:</span>
            </div>

            <div 
              v-for="c in venueConflicts" 
              :key="c.id"
              class="p-3 rounded-xl border border-red-200 bg-red-50/70 text-xs text-red-950 space-y-1"
            >
              <div class="flex items-center justify-between">
                <span class="font-extrabold">{{ c.title }}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-red-100 text-red-800 uppercase">
                  {{ c.type.replace('_', ' ') }}
                </span>
              </div>
              <p class="text-[11px] text-red-800">{{ c.message }}</p>
            </div>
          </div>

          <div v-else class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
            <CheckCircle2 class="w-4 h-4 text-emerald-600 shrink-0" />
            <span>No unresolved scheduling conflicts detected for this venue.</span>
          </div>

          <!-- Scheduled Activities List -->
          <div>
            <h4 class="text-xs font-bold text-slate-800 mb-2 flex items-center justify-between">
              <span>Scheduled Proposals & Reservations:</span>
              <span class="text-[11px] text-slate-400 font-normal">{{ venueActivities.length }} scheduled</span>
            </h4>

            <div v-if="venueActivities.length > 0" class="border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
              <table class="w-full text-xs text-left">
                <thead class="bg-slate-50 text-[10px] uppercase font-bold text-slate-600 border-b border-slate-200">
                  <tr>
                    <th class="p-2.5">Date</th>
                    <th class="p-2.5">Council</th>
                    <th class="p-2.5">Activity</th>
                    <th class="p-2.5">Status</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  <tr v-for="act in venueActivities" :key="act.id" class="hover:bg-slate-50">
                    <td class="p-2.5 font-bold text-slate-900 whitespace-nowrap">
                      {{ act.designForm?.dateImplementation || act.startDate }}
                    </td>
                    <td class="p-2.5">
                      <span class="px-1.5 py-0.5 rounded text-[10px] font-black bg-slate-100 text-slate-800 border uppercase">
                        {{ act.orgId }}
                      </span>
                    </td>
                    <td class="p-2.5 text-slate-800 font-medium">
                      {{ act.title }}
                    </td>
                    <td class="p-2.5">
                      <span 
                        class="px-2 py-0.5 rounded-full text-[10px] font-bold"
                        :class="act.status === 'Approved' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'"
                      >
                        {{ act.status === 'Approved' ? 'Confirmed' : 'Tentative' }}
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div v-else class="p-6 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-2xl">
              No active Action Plan proposals or DAD reservations currently target this venue.
            </div>
          </div>
        </div>

        <div class="pt-3 border-t border-slate-100 flex items-center justify-end shrink-0">
          <button
            @click="isVenueReservationsModalOpen = false"
            class="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>

  </div>
</template>

