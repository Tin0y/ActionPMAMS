import { ref, computed } from 'vue';
import { SystemDropdownOption, SystemOptionCategory, Activity, StudentOrganization } from '../types';
import { INITIAL_DROPDOWN_OPTIONS } from '../data/initialData';

function notifyOrganizationsUpdated(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('msun-organizations-updated'));
  }
}

const LS_SYSTEM_OPTIONS = 'msun_system_dropdown_options';

// Sanitize legacy or removed options (e.g. OSA is no longer part of the system)
function sanitizeOptionList(list: SystemDropdownOption[]): SystemDropdownOption[] {
  return list.filter(o => {
    if (!o) return false;
    if (o.id === 'opt_off_3') return false;
    if ((o.value || '').trim().toUpperCase() === 'OSA') return false;
    if ((o.label || '').trim().toUpperCase() === 'OSA') return false;
    return true;
  });
}

// Read from LocalStorage or initialize with defaults
const LS_WEEK_SEED_FLAG = 'msun_options_seed_timeframe_week_v1';

function ensureSeededCategories(list: SystemDropdownOption[]): { options: SystemDropdownOption[]; changed: boolean } {
  const result = [...list];
  let changed = false;

  const hasWeekOptions = result.some(o => o.category === 'timeframe_week');
  let alreadyMigrated = false;
  if (typeof localStorage !== 'undefined') {
    try {
      alreadyMigrated = localStorage.getItem(LS_WEEK_SEED_FLAG) === '1';
    } catch {}
  }

  if (!hasWeekOptions && !alreadyMigrated) {
    const weekSeeds = INITIAL_DROPDOWN_OPTIONS.filter(o => o.category === 'timeframe_week');
    const existingIds = new Set(result.map(o => o.id));
    weekSeeds.forEach(seed => {
      if (!existingIds.has(seed.id)) {
        result.push({ ...seed });
        changed = true;
      }
    });
  }

  if ((hasWeekOptions || changed) && !alreadyMigrated && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(LS_WEEK_SEED_FLAG, '1');
    } catch {}
  }

  // Ensure activity_type defaults (especially Off-Campus) are seeded if missing
  const actSeeds = INITIAL_DROPDOWN_OPTIONS.filter(o => o.category === 'activity_type');
  const existingIds = new Set(result.map(o => o.id));
  const existingActValues = new Set(result.filter(o => o.category === 'activity_type').map(o => (o.value || '').trim().toLowerCase()));
  actSeeds.forEach(seed => {
    if (!existingIds.has(seed.id) && !existingActValues.has((seed.value || '').trim().toLowerCase())) {
      result.push({ ...seed });
      existingIds.add(seed.id);
      changed = true;
    }
  });

  // Ensure newly added future-proofing categories are seeded once if absent
  const autoSeedCategories = [
    'official_signatory',
    'accreditation_requirement',
    'defer_reason',
    'officer_role',
    'sdg',
    'system_setting'
  ];
  const existingCats = new Set(result.map(o => o.category));
  for (const cat of autoSeedCategories) {
    if (!existingCats.has(cat)) {
      const seeds = INITIAL_DROPDOWN_OPTIONS.filter(o => o.category === cat);
      seeds.forEach(seed => {
        if (!existingIds.has(seed.id)) {
          result.push({ ...seed });
          existingIds.add(seed.id);
          changed = true;
        }
      });
    }
  }

  // Ensure individual required system_setting and official_signatory keys exist
  INITIAL_DROPDOWN_OPTIONS.filter(o => o.category === 'system_setting' || o.category === 'official_signatory').forEach(seed => {
    if (!existingIds.has(seed.id)) {
      result.push({ ...seed });
      existingIds.add(seed.id);
      changed = true;
    }
  });

  return { options: result, changed };
}

function loadInitialOptions(): SystemDropdownOption[] {
  try {
    const raw = localStorage.getItem(LS_SYSTEM_OPTIONS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const sanitized = sanitizeOptionList(parsed);
        const { options, changed } = ensureSeededCategories(sanitized);
        if (changed) {
          try {
            localStorage.setItem(LS_SYSTEM_OPTIONS, JSON.stringify(options));
          } catch {}
        }
        return options;
      }
    }
  } catch (err) {
    console.warn('[OptionsService] Error loading localStorage options:', err);
  }
  return sanitizeOptionList([...INITIAL_DROPDOWN_OPTIONS]);
}

// Global reactive state of options
export const systemOptions = ref<SystemDropdownOption[]>(loadInitialOptions());
export const isOptionsBackendSynced = ref<boolean>(true);

// Ensure clean state in localStorage on startup
try {
  systemOptions.value = sanitizeOptionList(systemOptions.value);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(LS_SYSTEM_OPTIONS, JSON.stringify(systemOptions.value));
  }
} catch (e) {
  // Ignore in SSR/testing
}

// Persist to LocalStorage
function persistOptions() {
  try {
    systemOptions.value = sanitizeOptionList(systemOptions.value);
    localStorage.setItem(LS_SYSTEM_OPTIONS, JSON.stringify(systemOptions.value));
  } catch (err) {
    console.warn('[OptionsService] Error saving to localStorage:', err);
  }
}

// Fetch from API in background on startup
export async function syncOptionsWithBackend(): Promise<void> {
  try {
    const res = await fetch('/api/options', { credentials: 'include', cache: 'no-store' });
    if (res.ok) {
      isOptionsBackendSynced.value = true;
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        const sanitized = sanitizeOptionList(json.data);
        const { options } = ensureSeededCategories(sanitized);
        systemOptions.value = options;
        persistOptions();
      }
    } else if (res.status === 404 || res.status === 502 || res.status === 503) {
      isOptionsBackendSynced.value = false;
    }
  } catch (err) {
    // Backend offline / Vite dev mode, LocalStorage handles it seamlessly
    if (err instanceof TypeError) {
      isOptionsBackendSynced.value = false;
    }
  }
}

// Category Configuration Registry
export interface OptionCategoryConfig {
  key: SystemOptionCategory;
  name: string;
  description: string;
  badgeColor: string;
}

const CONSISTENT_CATEGORY_BADGE = 'bg-blue-50 text-blue-800 border-blue-200';

export const OPTION_CATEGORIES: OptionCategoryConfig[] = [
  { key: 'fund_source', name: 'Fund Sources', description: 'Sources of budget and institutional financing', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'college', name: 'Colleges & Units', description: 'Colleges, executive bodies, and unit designations', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'office', name: 'Offices & Acronyms', description: 'Administrative office codes and approving units', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'venue', name: 'Venues & Locations', description: 'Campus venues and reservation sites', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'department', name: 'Departments & Programs', description: 'Academic and operational departments', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'activity_type', name: 'Activity Types', description: 'Activity format (In-Campus, Off-Campus, etc.)', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'person_assigned', name: 'Person Assigned', description: 'Default committees, roles, and lead officers', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'fiscal_year', name: 'Fiscal Years', description: 'Operational fiscal year labels and targets', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'org_category', name: 'Organization Categories', description: 'Student organization classifications', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'sub_organization', name: 'Sub-Organizations', description: 'Sub-organizations linked under a parent student organization', badgeColor: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  { key: 'timeframe', name: 'Timeframe Months', description: 'Months and semester timing choices', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'timeframe_week', name: 'Timeframe Weeks', description: 'Weekly and period timing choices for Action Plan', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'rating', name: 'Accomplishment Ratings', description: 'Performance rating scale for accomplishment forms', badgeColor: CONSISTENT_CATEGORY_BADGE },
  { key: 'sdg', name: 'SDGs & Strategic Goals', description: 'Sustainable Development Goals selectable in DAD forms', badgeColor: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  { key: 'accreditation_requirement', name: 'Accreditation Checklist', description: 'Required compliance documents for student organizations', badgeColor: 'bg-violet-50 text-violet-800 border-violet-200' },
  { key: 'defer_reason', name: 'Deferral Remarks', description: 'Preset review deferral reasons for approvers', badgeColor: 'bg-amber-50 text-amber-800 border-amber-200' },
  { key: 'officer_role', name: 'Officer & Office Roles', description: 'Editable positions available when creating or editing user accounts', badgeColor: 'bg-sky-50 text-sky-800 border-sky-200' },
  { key: 'official_signatory', name: 'Document Signatories', description: 'University officials shown on DAD & ACRPT exports (with live account auto-resolve)', badgeColor: 'bg-rose-50 text-rose-800 border-rose-200' },
  { key: 'other', name: 'Other Configurable Choices', description: 'Miscellaneous system options', badgeColor: CONSISTENT_CATEGORY_BADGE }
];

/**
 * Returns reactive options for a specific category
 */
export function getOptionsByCategory(category: string, activeOnly = false) {
  return computed(() => {
    let list = systemOptions.value.filter(o => o.category === category);
    if (activeOnly) {
      list = list.filter(o => o.isActive !== false);
    }
    return list.sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label));
  });
}

/**
 * Returns string labels for quick use in datalists or selects
 */
export function getOptionLabelsByCategory(category: string, activeOnly = true) {
  return computed(() => {
    const list = getOptionsByCategory(category, activeOnly).value;
    return list.map(o => o.label);
  });
}

/**
 * Calculate where an option is referenced in existing activities or organizations
 */
export function countOptionUsage(
  category: string, 
  value: string, 
  activities: Activity[], 
  organizations: StudentOrganization[] = [],
  label?: string
): { count: number; details: string[] } {
  const valNorm = (value || '').trim().toLowerCase();
  const labelNorm = (label || '').trim().toLowerCase();
  if (!valNorm && !labelNorm) return { count: 0, details: [] };

  const matchesExact = (candidate?: string | null): boolean => {
    const norm = (candidate || '').trim().toLowerCase();
    if (!norm) return false;
    return (Boolean(valNorm) && norm === valNorm) || (Boolean(labelNorm) && norm === labelNorm);
  };

  const details: string[] = [];
  let count = 0;

  if (category === 'fund_source') {
    activities.forEach(a => {
      if (matchesExact(a.fundSource) || matchesExact(a.designForm?.budgetSource)) {
        count++;
        if (details.length < 3) details.push(`Activity: "${a.title}"`);
      }
    });
  } else if (category === 'venue') {
    activities.forEach(a => {
      if (matchesExact(a.venue) || matchesExact(a.designForm?.venue)) {
        count++;
        if (details.length < 3) details.push(`Activity: "${a.title}"`);
      }
    });
  } else if (category === 'department') {
    activities.forEach(a => {
      if (matchesExact(a.designForm?.department) || matchesExact(a.accomplishmentForm?.department)) {
        count++;
        if (details.length < 3) details.push(`Activity: "${a.title}"`);
      }
    });
  } else if (category === 'college') {
    activities.forEach(a => {
      if (matchesExact(a.designForm?.unitCollege) || matchesExact(a.accomplishmentForm?.unitCollege)) {
        count++;
        if (details.length < 3) details.push(`Activity: "${a.title}"`);
      }
    });
    organizations.forEach(o => {
      if (matchesExact((o as any).college) || matchesExact(o.name)) {
        count++;
        if (details.length < 3) details.push(`Org: "${o.name}"`);
      }
    });
  } else if (category === 'office') {
    activities.forEach(a => {
      if (matchesExact(a.office) || matchesExact(a.orgId)) {
        count++;
        if (details.length < 3) details.push(`Activity: "${a.title}"`);
      }
    });
    organizations.forEach(o => {
      if (matchesExact(o.acronym) || matchesExact(o.id)) {
        count++;
        if (details.length < 3) details.push(`Org: "${o.acronym}"`);
      }
    });
  } else if (category === 'activity_type') {
    activities.forEach(a => {
      if (matchesExact((a as any).activityType) || matchesExact(a.designForm?.activityType)) {
        count++;
        if (details.length < 3) details.push(`Activity: "${a.title}"`);
      }
    });
  } else if (category === 'person_assigned') {
    activities.forEach(a => {
      if (matchesExact(a.personAssigned)) {
        count++;
        if (details.length < 3) details.push(`Activity: "${a.title}"`);
      }
    });
  } else if (category === 'fiscal_year') {
    activities.forEach(a => {
      if (matchesExact(a.fiscalYear)) {
        count++;
        if (details.length < 3) details.push(`Activity: "${a.title}"`);
      }
    });
  } else if (category === 'org_category') {
    organizations.forEach(o => {
      if (matchesExact((o as any).category) || matchesExact(o.nature)) {
        count++;
        if (details.length < 3) details.push(`Org: "${o.name}"`);
      }
    });
  } else if (category === 'timeframe') {
    activities.forEach(a => {
      if (matchesExact(a.timeframeMonth)) {
        count++;
        if (details.length < 3) details.push(`Activity: "${a.title}"`);
      }
    });
  } else if (category === 'timeframe_week') {
    activities.forEach(a => {
      if (matchesExact(a.timeframeWeek)) {
        count++;
        if (details.length < 3) details.push(`Activity: "${a.title}"`);
      }
    });
  }

  return { count, details };
}

/**
 * Sync an option mutation with the backend REST API when available.
 * Rejects on real backend validation/auth failures so state can roll back;
 * allows offline/static preview fallback when no backend endpoint responds.
 */
async function syncOptionMutation(url: string, init: RequestInit): Promise<void> {
  try {
    const res = await fetch(url, {
      credentials: 'include',
      ...init
    });
    if (res.ok) {
      isOptionsBackendSynced.value = true;
      return;
    }
    if (res.status === 404) {
      // On single-item PUT 404, try creating/upserting via POST /api/options in case a newly seeded option isn't yet in DB
      if ((init.method || '').toUpperCase() === 'PUT' && url.startsWith('/api/options/') && init.body) {
        const upsertRes = await fetch('/api/options', {
          method: 'POST',
          credentials: 'include',
          headers: init.headers || { 'Content-Type': 'application/json' },
          body: init.body
        });
        if (upsertRes.ok) {
          isOptionsBackendSynced.value = true;
          return;
        }
        if (upsertRes.status !== 404 && upsertRes.status !== 502 && upsertRes.status !== 503) {
          const errData = await upsertRes.json().catch(() => ({}));
          throw new Error(errData?.error || errData?.message || `Request failed (${upsertRes.status})`);
        }
      }
      isOptionsBackendSynced.value = false;
      return;
    }
    if (res.status === 502 || res.status === 503) {
      isOptionsBackendSynced.value = false;
      return;
    }
    let message = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      message = data?.error || data?.message || message;
    } catch {
      // Ignore JSON parse errors on plain-text error responses
    }
    throw new Error(message);
  } catch (err: any) {
    // Re-throw explicit HTTP rejections, but fall back cleanly if offline/serverless
    if (err instanceof TypeError) {
      isOptionsBackendSynced.value = false;
      console.warn('[OptionsService] Backend unreachable, persisted locally:', err.message);
      return;
    }
    throw err;
  }
}

/**
 * Add or update an option
 */
export async function saveDropdownOption(opt: Partial<SystemDropdownOption>): Promise<SystemDropdownOption> {
  const label = (opt.label || '').trim();
  const value = (opt.value || opt.label || '').trim();
  const category = (opt.category || 'other').trim() as SystemOptionCategory;

  if (!label) {
    throw new Error('Option name/label is required');
  }

  const existingIdx = opt.id 
    ? systemOptions.value.findIndex(o => o.id === opt.id)
    : -1;

  // Duplicate check for new options in same category (scoped by parentOrgId for sub_organization)
  if (existingIdx === -1) {
    const incomingParent = String(opt.metadata?.parentOrgId || opt.metadata?.parentOrgAcronym || '').trim().toLowerCase();
    const dup = systemOptions.value.find(o => {
      if (o.category !== category || o.label.toLowerCase() !== label.toLowerCase()) return false;
      if (category === 'sub_organization' && incomingParent) {
        const existingParent = String(o.metadata?.parentOrgId || o.metadata?.parentOrgAcronym || '').trim().toLowerCase();
        return existingParent === incomingParent;
      }
      return true;
    });
    if (dup) {
      // If previously deactivated, reactivate it
      if (!dup.isActive) {
        const prevUpdatedAt = dup.updatedAt;
        dup.isActive = true;
        dup.updatedAt = new Date().toISOString();
        try {
          await syncOptionMutation(`/api/options/${dup.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(dup)
          });
        } catch (err) {
          dup.isActive = false;
          dup.updatedAt = prevUpdatedAt;
          throw err;
        }
        persistOptions();
        return dup;
      }
      throw new Error(`An option named "${label}" already exists in ${category}.`);
    }
  }

  const now = new Date().toISOString();
  let savedOption: SystemDropdownOption;

  if (existingIdx !== -1) {
    const current = systemOptions.value[existingIdx];
    const snapshot = { ...current };
    savedOption = {
      ...current,
      ...opt,
      id: current.id,
      label,
      value,
      category,
      isSystemProtected: current.isSystemProtected,
      updatedAt: now
    };
    systemOptions.value[existingIdx] = savedOption;

    try {
      await syncOptionMutation(`/api/options/${savedOption.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(savedOption)
      });
    } catch (err) {
      systemOptions.value[existingIdx] = snapshot;
      throw err;
    }
  } else {
    const maxOrder = systemOptions.value
      .filter(o => o.category === category)
      .reduce((max, cur) => Math.max(max, cur.order || 0), 0);

    savedOption = {
      id: opt.id || `opt_${category}_${Date.now().toString(36)}`,
      category,
      label,
      value,
      description: opt.description || '',
      order: opt.order ?? (maxOrder + 1),
      isActive: opt.isActive !== false,
      isSystemProtected: Boolean(opt.isSystemProtected),
      metadata: opt.metadata || {},
      createdAt: now,
      updatedAt: now
    };

    systemOptions.value.push(savedOption);

    try {
      await syncOptionMutation('/api/options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(savedOption)
      });
    } catch (err) {
      const rollbackIdx = systemOptions.value.findIndex(o => o.id === savedOption.id);
      if (rollbackIdx !== -1) systemOptions.value.splice(rollbackIdx, 1);
      throw err;
    }
  }

  persistOptions();
  if (savedOption.category === 'sub_organization') {
    notifyOrganizationsUpdated();
  }
  return savedOption;
}

/**
 * Toggle Active status
 */
export async function toggleDropdownOptionActive(id: string): Promise<SystemDropdownOption | null> {
  const opt = systemOptions.value.find(o => o.id === id);
  if (!opt) return null;

  const prevActive = opt.isActive;
  const prevUpdatedAt = opt.updatedAt;
  opt.isActive = !opt.isActive;
  opt.updatedAt = new Date().toISOString();

  try {
    await syncOptionMutation(`/api/options/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: opt.id,
        category: opt.category,
        label: opt.label,
        value: opt.value,
        description: opt.description,
        order: opt.order,
        isActive: opt.isActive,
        isSystemProtected: opt.isSystemProtected,
        metadata: opt.metadata
      })
    });
  } catch (err) {
    opt.isActive = prevActive;
    opt.updatedAt = prevUpdatedAt;
    throw err;
  }

  persistOptions();
  if (opt.category === 'sub_organization') {
    notifyOrganizationsUpdated();
  }
  return opt;
}

/**
 * Delete option (with protection & usage check)
 */
export async function deleteDropdownOption(
  id: string, 
  activities: Activity[] = [], 
  organizations: StudentOrganization[] = []
): Promise<{ success: boolean; message?: string }> {
  const idx = systemOptions.value.findIndex(o => o.id === id);
  if (idx === -1) return { success: false, message: 'Option not found' };

  const opt = systemOptions.value[idx];

  if (opt.isSystemProtected) {
    return {
      success: false,
      message: `"${opt.label}" is a protected system option and cannot be deleted.`
    };
  }

  const usage = countOptionUsage(opt.category, opt.value, activities, organizations, opt.label);
  if (usage.count > 0) {
    return {
      success: false,
      message: `"${opt.label}" is currently referenced by ${usage.count} record(s) (${usage.details.join(', ')}). To protect historical action plans, please deactivate it instead of deleting.`
    };
  }

  const deletedSnapshot = { ...opt };
  systemOptions.value.splice(idx, 1);

  try {
    await syncOptionMutation(`/api/options/${id}`, { method: 'DELETE' });
  } catch (err: any) {
    systemOptions.value.splice(idx, 0, deletedSnapshot);
    return { success: false, message: err?.message || 'Failed to delete option.' };
  }

  persistOptions();
  if (opt.category === 'sub_organization') {
    notifyOrganizationsUpdated();
  }
  return { success: true };
}

/**
 * Reorder options within a category
 */
export async function reorderDropdownOptions(category: string, orderedIds: string[]): Promise<void> {
  const previousOrders = new Map<string, { order: number; updatedAt?: string }>();
  systemOptions.value.forEach(opt => {
    if (opt.category === category) {
      previousOrders.set(opt.id, { order: opt.order, updatedAt: opt.updatedAt });
    }
  });

  orderedIds.forEach((id, idx) => {
    const opt = systemOptions.value.find(o => o.id === id && o.category === category);
    if (opt) {
      opt.order = idx + 1;
      opt.updatedAt = new Date().toISOString();
    }
  });

  try {
    await syncOptionMutation('/api/options/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category, orderedIds })
    });
  } catch (err) {
    systemOptions.value.forEach(opt => {
      const prev = previousOrders.get(opt.id);
      if (prev) {
        opt.order = prev.order;
        opt.updatedAt = prev.updatedAt;
      }
    });
    throw err;
  }

  persistOptions();
}

/**
 * Institutional System Settings & Branding Helpers (stored in apmams.system_dropdown_options category='system_setting')
 */
export function getSystemSetting(settingKey: string, fallback: string): string {
  const opt = systemOptions.value.find(
    o => o.category === 'system_setting' && o.label === settingKey && o.isActive !== false
  );
  const val = (opt?.value || '').trim();
  return val || fallback;
}

export function getCampusCode(): string {
  return getSystemSetting('campus_code', 'MSUN').toUpperCase();
}

export function getOrgRegPrefix(): string {
  return getSystemSetting('org_reg_prefix', 'MSUN-SO').toUpperCase();
}

export function getEmailDomain(): string {
  return getSystemSetting('email_domain', 'msunaawan.edu.ph').replace(/^@+/, '').toLowerCase();
}

export function getDocumentHeaderUrl(): string {
  return getSystemSetting('document_header_url', '/msun-header.png');
}

export function getDocumentFooterUrl(): string {
  return getSystemSetting('document_footer_url', '/msun-footer.png');
}

export async function saveSystemSetting(
  id: string,
  settingKey: string,
  value: string,
  description: string
): Promise<SystemDropdownOption> {
  const existing = systemOptions.value.find(o => o.id === id || (o.category === 'system_setting' && o.label === settingKey));
  return saveDropdownOption({
    id: existing?.id || id,
    category: 'system_setting',
    label: settingKey,
    value: value.trim(),
    description: existing?.description || description,
    order: existing?.order || 1,
    isActive: true,
    isSystemProtected: true,
    metadata: { ...(existing?.metadata || {}), settingKey }
  });
}

/**
 * Official Document Signatory lookup & update helpers
 */
export function getOfficialSignatoryOption(slot: string): SystemDropdownOption | undefined {
  const upper = slot.trim().toUpperCase();
  return systemOptions.value.find(
    o =>
      o.category === 'official_signatory' &&
      o.isActive !== false &&
      (String(o.value || '').trim().toUpperCase() === upper ||
        String(o.metadata?.slot || '').trim().toUpperCase() === upper)
  );
}

/**
 * Officer & Office Roles lookup by scope ('college_org' | 'central_org' | 'osd' | 'ovcsas')
 */
export function getOfficerRolesForScope(
  scope: 'college_org' | 'central_org' | 'osd' | 'ovcsas'
): string[] {
  const active = systemOptions.value
    .filter(o => o.category === 'officer_role' && o.isActive !== false)
    .sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label));

  const matched = active
    .filter(o => {
      const scopes = Array.isArray(o.metadata?.scopes) ? o.metadata.scopes : [];
      if (scopes.length === 0) {
        // Custom roles added without explicit scope apply to student organizations by default
        return scope === 'college_org' || scope === 'central_org';
      }
      return scopes.includes(scope);
    })
    .map(o => o.label.trim())
    .filter(Boolean);

  return Array.from(new Set(matched));
}

/**
 * Dynamically extracts active College acronyms from Options Manager ('college') and DB College organizations
 * so College Dean roles (e.g. CBIT Dean, CELS Dean, CESS Dean, CFMS Dean, plus any new College) stay automatic.
 */
export function getDynamicCollegeCodes(organizations: StudentOrganization[] = []): string[] {
  const codes: string[] = [];
  const seen = new Set<string>();
  const addCode = (raw?: string | null) => {
    const clean = (raw || '').trim().toUpperCase();
    if (!clean || ['SSC', 'KAABAG', 'SENSSO', 'SENSO', 'OSD', 'OVCSAS', 'ADMIN', 'ALL'].includes(clean)) return;
    const canonical = clean === 'CMFS' || clean === 'FIMSSO'
      ? 'CFMS'
      : clean === 'ELSSA'
        ? 'CELS'
        : clean === 'CBIT SEC'
          ? 'CBIT'
          : clean === 'CESS SO'
            ? 'CESS'
            : clean;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      codes.push(canonical);
    }
  };

  // 1. Check live College-type student organizations
  for (const org of organizations) {
    if (!org || String(org.status || '').toLowerCase() === 'inactive') continue;
    const explicitType = String(org.type || org.organizationType || '').trim().toUpperCase();
    const upperId = (org.id || org.acronym || '').trim().toUpperCase();
    const isCollege =
      explicitType === 'COLLEGE' ||
      (explicitType !== 'CENTRAL' && ['CBIT', 'CBIT SEC', 'CELS', 'ELSSA', 'CFMS', 'CMFS', 'FIMSSO', 'CESS', 'CESS SO'].includes(upperId));
    if (isCollege) {
      addCode(org.id || org.acronym);
    }
  }

  // 2. Also inspect active Options Manager 'college' options that represent academic colleges
  const collegeOpts = systemOptions.value
    .filter(o => o.category === 'college' && o.isActive !== false)
    .sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label));

  for (const opt of collegeOpts) {
    const label = (opt.label || '').trim();
    const value = (opt.value || '').trim();
    const isAcademicCollege =
      /\bcollege\b/i.test(label) || /\bcollege\b/i.test(value) || opt.metadata?.isCollege === true;
    if (!isAcademicCollege) continue;
    const parenMatch = label.match(/\(([A-Za-z0-9\- ]{2,12})\)\s*$/);
    if (parenMatch && parenMatch[1]) {
      addCode(parenMatch[1]);
    } else if (/^[A-Za-z0-9]{2,10}$/.test(value)) {
      addCode(value);
    }
  }

  // Ensure baseline order if none resolved
  if (codes.length === 0) {
    return ['CBIT', 'CELS', 'CESS', 'CFMS'];
  }
  return codes;
}

// Options are synced from backend once a session is verified (in App.vue) to avoid unauthenticated 401 noise on landing.

