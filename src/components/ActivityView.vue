<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { Activity, OrgId, ActivityStatus, UserAccount, StudentOrganization } from '../types';
import { 
  Search, 
  Clock, 
  CheckCircle2,
  XCircle, 
  MapPin, 
  Coins, 
  Users, 
  Tag, 
  Calendar,
  Building2, 
  SlidersHorizontal, 
  FileText, 
  FileEdit,
  Award,
  ShieldAlert,
  LayoutGrid,
  Table as TableIcon,
  Inbox,
  Info,
  ArrowLeftRight,
  X
} from 'lucide-vue-next';
import { ORGANIZATIONS, ORG_COLORS, getOrgTheme, isCollegeOrg, getActiveParentOrganizations } from '../data/initialData';
import { isSameOrg, isActivityTaggedForOrg, resolveActiveStudentOrganizations } from '../utils/organizationUtils';
import { isActivityEligibleForActivityView } from '../utils/activityVisibility';
import { getFiscalYears, subscribeToOrganizations, type Unsubscribe } from '../services/db';
import OrgBadge from './OrgBadge.vue';

const props = withDefaults(
  defineProps<{
    activities: Activity[];
    selectedOrgFilter: OrgId | 'ALL';
    currentUser?: UserAccount | null;
    fiscalYear?: string;
    organizations?: StudentOrganization[];
  }>(),
  {
    fiscalYear: 'ALL',
    organizations: () => []
  }
);

const liveOrgs = ref<StudentOrganization[]>([]);
let unsubscribeOrgs: Unsubscribe | null = null;

onMounted(() => {
  unsubscribeOrgs = subscribeToOrganizations((orgs) => {
    liveOrgs.value = orgs;
  });
});

onUnmounted(() => {
  if (unsubscribeOrgs) unsubscribeOrgs();
});

const activeOrganizations = computed<StudentOrganization[]>(() =>
  resolveActiveStudentOrganizations(props.organizations, liveOrgs.value, getActiveParentOrganizations())
);

const emit = defineEmits<{
  (e: 'selectOrgFilter', org: OrgId | 'ALL'): void;
  (e: 'openCalendarModal'): void;
  (e: 'addActivityClick'): void;
  (e: 'selectActivity', activity: Activity): void;
  (e: 'toggleStatus', activityId: string): void;
}>();

const searchQuery = ref('');
const statusFilter = ref<'ALL' | 'Approved' | 'Pending' | 'Draft' | 'Rejected'>('ALL');
const selectedFiscalYear = ref<string>(props.fiscalYear || 'ALL');
const displayMode = ref<'cards' | 'table'>('cards');

// Dynamically derive available fiscal years from registered database fiscal years and loaded activities
const availableFiscalYears = computed<string[]>(() => {
  const years = new Set<string>();

  try {
    const list = getFiscalYears();
    for (const item of list) {
      if (item.status !== 'Archived') {
        const name = (item.name || item.fiscalYear || '').trim();
        const num = name.replace(/\D/g, '');
        if (num && num !== '2026') {
          years.add(`FY ${num}`);
        } else if (name && !name.includes('2026')) {
          years.add(name);
        }
      }
    }
  } catch (err) {
    // fallback
  }

  if (props.activities && props.activities.length > 0) {
    for (const act of props.activities) {
      const raw = (act.fiscalYear || '').trim();
      const num = raw.replace(/\D/g, '');
      if (num && num !== '2026') {
        years.add(`FY ${num}`);
      }
    }
  }

  if (years.size === 0) {
    years.add('FY 2027');
  }

  const sorted = Array.from(years).sort((a, b) => {
    const numA = parseInt(a.replace(/\D/g, '') || '0', 10);
    const numB = parseInt(b.replace(/\D/g, '') || '0', 10);
    return numB - numA;
  });

  return ['ALL', ...sorted];
});

// Watch for availableFiscalYears changes to keep selection valid
watch(
  availableFiscalYears,
  (fys) => {
    if (selectedFiscalYear.value !== 'ALL' && !fys.includes(selectedFiscalYear.value)) {
      selectedFiscalYear.value = 'ALL';
    }
  },
  { immediate: true }
);

// Watch for fiscal year prop changes
watch(
  () => props.fiscalYear,
  (newFy) => {
    if (newFy && selectedFiscalYear.value === 'ALL') {
      // Keep or adapt
    }
  }
);

// Detect user's own organization. In Activity Management, student orgs/advisers/deans see their org's activities,
// while institutional reviewers (Admin, OSD, OVCSAS) can browse and filter across all student organizations.
const userOrg = computed<OrgId | null>(() => {
  const activeRole = (props.currentUser?.activeRole || props.currentUser?.role || '').toUpperCase();
  if (
    activeRole === 'ROLE_ADMIN' ||
    activeRole === 'SYSTEM ADMINISTRATOR' ||
    activeRole === 'ROLE_OSD' ||
    activeRole === 'ROLE_OVCSAS'
  ) {
    return null;
  }
  const rawOrg = (props.currentUser?.orgId || '').trim().toUpperCase();
  if (rawOrg && !['ADMIN', 'COLLEGE', 'OSD', 'OVCSAS', 'OC', 'ALL'].includes(rawOrg)) {
    return props.currentUser!.orgId as OrgId;
  }
  return null;
});

const isActivityRejected = (act: Activity): boolean => {
  if (!act) return false;
  return act.actionPlanStatus === 'Rejected' ||
         act.actionPlanDecision === 'Rejected' ||
         act.status === 'Rejected' || 
         act.status === 'REJECTED' || 
         act.approvalStatus === 'Rejected' || 
         act.workflowStatus === 'REJECTED';
};

const isActivityApproved = (act: Activity): boolean => {
  if (!act || isActivityRejected(act)) return false;
  // An activity can ONLY be Approved in Activity Management if it is totally approved in the workflow approval
  // i.e., DAD form submitted AND full review workflow completed!
  if (!act.designForm?.isCompleted) return false;

  const max = isCollegeOrg(act.orgId) ? 7 : 6;
  const finalStep = act.timeline?.find(s => s.id === max);
  if (finalStep?.status === 'completed') return true;
  if (act.timeline && act.timeline.length > 0 && act.timeline.every(s => s.status === 'completed')) {
    return true;
  }
  if (act.accomplishmentForm?.isCompleted && (act.workflowStatus === 'COMPLETED' || act.status === 'COMPLETED')) {
    return true;
  }
  return false;
};

const isActivityDraft = (act: Activity): boolean => {
  if (!act || isActivityRejected(act) || isActivityApproved(act)) return false;
  // If the DAD form was still not submitted, it will label as draft
  if (!act.designForm?.isCompleted) return true;
  if (act.status === 'Draft' || act.status === 'DRAFT') return true;
  return false;
};

const isActivityPending = (act: Activity): boolean => {
  if (!act || isActivityRejected(act) || isActivityApproved(act) || isActivityDraft(act)) return false;
  // If DAD form is submitted and not totally approved, it is pending
  return Boolean(act.designForm?.isCompleted);
};

const filtered = computed(() => {
  return props.activities.filter((act) => {
    // Only activities approved from the proposed Action Plan (or in active/completed DAD workflow) show in Activity View
    if (!isActivityEligibleForActivityView(act)) {
      return false;
    }

    // If the active user belongs to an organization, show own org's activities AND activities they are tagged in
    if (userOrg.value) {
      if (!isSameOrg(act.orgId, userOrg.value) && !isActivityTaggedForOrg(act, userOrg.value)) return false;
    } else {
      if (
        props.selectedOrgFilter !== 'ALL' &&
        !isSameOrg(act.orgId, props.selectedOrgFilter) &&
        !isActivityTaggedForOrg(act, props.selectedOrgFilter)
      ) return false;
    }

    // Fiscal Year filter
    if (selectedFiscalYear.value !== 'ALL' && selectedFiscalYear.value !== 'All Fiscal Years') {
      const fyDigits = selectedFiscalYear.value.replace(/\D/g, '');
      const actYear = (act.fiscalYear || '').replace(/\D/g, '');
      const matchesYear = !fyDigits || actYear === fyDigits || (act.startDate && act.startDate.startsWith(fyDigits));
      if (!matchesYear) return false;
    }

    const isRejected = isActivityRejected(act);
    const isApproved = isActivityApproved(act);
    const isDraft = isActivityDraft(act);
    const isPending = isActivityPending(act);

    // Status Filter:
    // 'ALL' displays active/operational activities (Approved, Pending, Draft) and excludes Rejected proposals
    if (statusFilter.value === 'ALL') {
      if (isRejected) return false;
    } else if (statusFilter.value === 'Approved') {
      if (!isApproved) return false;
    } else if (statusFilter.value === 'Pending') {
      if (!isPending) return false;
    } else if (statusFilter.value === 'Draft') {
      if (!isDraft) return false;
    } else if (statusFilter.value === 'Rejected') {
      if (!isRejected) return false;
    }

    const q = (searchQuery.value || '').trim().toLowerCase();
    const matchesSearch =
      !q ||
      (act.title || '').toLowerCase().includes(q) ||
      (act.programActivity || '').toLowerCase().includes(q) ||
      (act.id || '').toLowerCase().includes(q) ||
      (act.venue || '').toLowerCase().includes(q) ||
      (act.description || '').toLowerCase().includes(q) ||
      (act.strategicObjectives || '').toLowerCase().includes(q) ||
      (act.orgId || '').toLowerCase().includes(q) ||
      (act.office || '').toLowerCase().includes(q);

    return matchesSearch;
  });
});

const getOrgName = (orgId: OrgId) => {
  const org = activeOrganizations.value.find((o) => isSameOrg(o.id, orgId) || isSameOrg(o.acronym, orgId))
    || ORGANIZATIONS.find((o) => isSameOrg(o.id, orgId) || isSameOrg(o.acronym, orgId));
  return org ? org.name : orgId;
};

const getStatusFilterClass = (s: 'ALL' | 'Approved' | 'Pending' | 'Draft' | 'Rejected') => {
  if (statusFilter.value !== s) {
    return 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50';
  }
  switch (s) {
    case 'Approved':
      return 'bg-emerald-600 text-white shadow-xs font-bold ring-1 ring-emerald-700/20';
    case 'Rejected':
      return 'bg-rose-600 text-white shadow-xs font-bold ring-1 ring-rose-700/20';
    case 'Pending':
      return 'bg-amber-500 text-white shadow-xs font-bold ring-1 ring-amber-600/20';
    case 'Draft':
      return 'bg-slate-700 text-white shadow-xs font-bold ring-1 ring-slate-800/20';
    case 'ALL':
    default:
      return 'bg-blue-600 text-white shadow-xs font-bold ring-1 ring-blue-700/20';
  }
};
</script>

<template>
  <div class="space-y-6">
    <!-- Header: Activity Management -->
    <div class="bg-white rounded-2xl border border-[#E0E7F1] shadow-xs p-6">
      <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div class="flex items-center gap-2 mb-1">
            <span class="page-kicker">
              Activities &amp; Proposals
            </span>
            <span class="text-xs text-slate-500">{{ selectedFiscalYear !== 'ALL' ? `FY ${selectedFiscalYear}` : 'All Fiscal Years' }}</span>
          </div>
          <h2 class="page-title flex items-center gap-2">
            <span>Activity: Create, Manage, and Track</span>
            <span
              class="info-cue"
              :title="`Track your organization's activities, detailed activity designs (DAD), venues, and review status ${selectedFiscalYear !== 'ALL' ? `for ${selectedFiscalYear}` : 'across all academic years'}.`"
            >
              <Info class="w-3.5 h-3.5" />
            </span>
          </h2>
        </div>

        <div class="flex items-center gap-2.5 shrink-0 flex-wrap">
          <div class="px-3 py-1.5 bg-blue-50/80 border border-blue-200 rounded-xl flex items-center gap-1.5 shadow-2xs">
            <span class="text-xs font-semibold text-blue-800">Showing:</span>
            <span class="text-xs font-black text-blue-950">{{ filtered.length }} Activities</span>
          </div>

          <button
            @click="emit('openCalendarModal')"
            class="btn-primary"
            title="Open Activity Calendar Schedule"
          >
            <Calendar class="w-4 h-4 text-white" />
            <span>Open Calendar Schedule</span>
          </button>
        </div>
      </div>

      <!-- Organization Selection Bar: If organization user, only show their own council (other orgs cannot be seen) -->
      <div v-if="userOrg" class="mt-4 pt-3.5 border-t border-slate-100 flex items-center justify-between gap-3 flex-wrap">
        <div class="flex items-center gap-2 min-w-0 max-w-full">
          <span class="text-xs font-semibold text-slate-500 shrink-0">Your Organization:</span>
          <span 
            class="px-3 py-1 rounded-lg text-xs font-bold border shadow-2xs inline-flex items-center gap-1.5 max-w-full overflow-hidden leading-snug"
            :class="[
              getOrgTheme(userOrg).badgeBg,
              getOrgTheme(userOrg).badgeText,
              getOrgTheme(userOrg).badgeBorder
            ]"
          >
            <span class="font-extrabold shrink-0">{{ userOrg }}</span>
            <span class="font-medium opacity-85 text-[11px] truncate max-w-[200px] sm:max-w-md">— {{ getOrgName(userOrg) }}</span>
          </span>
        </div>
        <span class="text-[11px] text-slate-500 font-medium bg-slate-50 border border-slate-200 px-2.5 py-1 rounded-md max-w-full">
          🔒 Organization Workspace: Showing activities for {{ userOrg }}
        </span>
      </div>

      <!-- Organization Selection Bar for Admin / Institutional Reviewers -->
      <div v-else class="mt-4 pt-3.5 border-t border-slate-100 flex items-center gap-2 overflow-x-auto pb-1 max-w-full">
        <!-- All Councils Button -->
        <button
          type="button"
          @click="emit('selectOrgFilter', 'ALL')"
          class="px-3.5 py-1.5 rounded-lg text-xs font-bold shrink-0 transition-all cursor-pointer border"
          :class="selectedOrgFilter === 'ALL'
            ? 'bg-[#0f172a] text-white border-transparent shadow-xs'
            : 'bg-slate-50/70 text-blue-900 border-slate-200/90 hover:bg-blue-50/60 hover:border-blue-200 hover:text-blue-800'"
          title="All Councils"
        >
          All Councils
        </button>

        <!-- Individual Council Buttons with distinct organization color identification -->
        <button
          v-for="org in activeOrganizations"
          :key="org.id"
          type="button"
          @click="emit('selectOrgFilter', org.id)"
          class="px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 transition-all cursor-pointer border shadow-2xs flex items-center gap-1.5"
          :class="[
            getOrgTheme(org.id).badgeBg,
            getOrgTheme(org.id).badgeText,
            getOrgTheme(org.id).badgeBorder,
            selectedOrgFilter === org.id
              ? 'ring-2 ring-slate-900 ring-offset-1 font-black shadow-xs scale-105'
              : 'hover:opacity-90'
          ]"
          :title="`${org.acronym} - ${org.name}`"
        >
          <span>{{ org.acronym }}</span>
        </button>
      </div>
    </div>

    <!-- Filters and Layout controls -->
    <div class="bg-white rounded-2xl border border-[#E0E7F1] shadow-xs p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
      <!-- Search Input -->
      <div class="relative flex-1">
        <Search class="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          v-model="searchQuery"
          placeholder="Filter activities by keyword, title, venue, or details..."
          class="w-full pl-10 pr-9 py-2 text-xs bg-slate-50 border border-[#E0E7F1] rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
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

      <div class="flex flex-wrap items-center gap-2">
        <!-- Fiscal Year Filter -->
        <div class="flex items-center bg-[#F8FAFC] p-1 rounded-xl border border-[#E0E7F1] gap-0.5">
          <button
            v-for="fy in availableFiscalYears"
            :key="fy"
            @click="selectedFiscalYear = fy"
            class="px-2.5 py-1 text-xs font-semibold rounded-lg transition-all cursor-pointer"
            :class="selectedFiscalYear === fy
              ? 'bg-blue-600 text-white shadow-2xs font-bold'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'"
          >
            {{ fy }}
          </button>
        </div>

        <!-- Status Filter -->
        <div class="flex items-center bg-[#F8FAFC] p-1 rounded-xl border border-[#E0E7F1] gap-0.5">
          <button
            v-for="s in (['ALL', 'Approved', 'Pending', 'Draft', 'Rejected'] as const)"
            :key="s"
            @click="statusFilter = s"
            class="px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer"
            :class="getStatusFilterClass(s)"
          >
            {{ s }}
          </button>
        </div>

        <!-- View Switcher (Cards vs Table) -->
        <div class="flex items-center bg-[#F8FAFC] p-1 rounded-xl border border-[#E0E7F1] gap-0.5">
          <button
            @click="displayMode = 'cards'"
            class="px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer flex items-center gap-1.5"
            :class="displayMode === 'cards'
              ? 'bg-blue-600 text-white shadow-xs font-bold ring-1 ring-blue-700/20'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'"
            title="Switch to Cards View"
          >
            <LayoutGrid class="w-3.5 h-3.5" />
            <span>Cards</span>
          </button>
          <button
            @click="displayMode = 'table'"
            class="px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer flex items-center gap-1.5"
            :class="displayMode === 'table'
              ? 'bg-blue-600 text-white shadow-xs font-bold ring-1 ring-blue-700/20'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'"
            title="Switch to Table View"
          >
            <TableIcon class="w-3.5 h-3.5" />
            <span>Table</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Empty State when filtered activities is 0 -->
    <div 
      v-if="filtered.length === 0"
      class="bg-white rounded-2xl border border-slate-200 p-8 sm:p-12 text-center shadow-xs flex flex-col items-center justify-center my-4 animate-in fade-in duration-150"
    >
      <div 
        class="w-14 h-14 rounded-2xl flex items-center justify-center mb-3 shadow-xs"
        :class="statusFilter === 'Approved'
          ? 'bg-emerald-50 text-emerald-600 ring-4 ring-emerald-50/50'
          : statusFilter === 'Rejected'
          ? 'bg-rose-50 text-rose-600 ring-4 ring-rose-50/50'
          : statusFilter === 'Pending'
          ? 'bg-amber-50 text-amber-600 ring-4 ring-amber-50/50'
          : 'bg-slate-100 text-slate-500 ring-4 ring-slate-50'"
      >
        <CheckCircle2 v-if="statusFilter === 'Approved'" class="w-7 h-7" />
        <XCircle v-else-if="statusFilter === 'Rejected'" class="w-7 h-7" />
        <Clock v-else-if="statusFilter === 'Pending'" class="w-7 h-7" />
        <Inbox v-else class="w-7 h-7" />
      </div>
      <h3 class="text-base font-black text-slate-900 mb-1">
        No {{ statusFilter !== 'ALL' ? statusFilter : '' }} Activities Found
      </h3>
      <p class="text-xs text-slate-500 max-w-sm mb-4">
        {{ statusFilter !== 'ALL' ? `There are currently no activities matching the "${statusFilter}" status filter for ${selectedFiscalYear}.` : `No activities found matching your current search or filter criteria.` }}
      </p>
      <button 
        v-if="statusFilter !== 'ALL' || selectedFiscalYear !== 'ALL' || searchQuery"
        @click="statusFilter = 'ALL'; selectedFiscalYear = 'ALL'; searchQuery = ''"
        class="px-4 py-2 text-xs font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-xl transition cursor-pointer"
      >
        Reset Filters to View All
      </button>
    </div>

    <!-- Cards Mode -->
    <div v-else-if="displayMode === 'cards'" class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
      <div
        v-for="activity in filtered"
        :key="activity.id"
        class="bg-white rounded-2xl border shadow-xs hover:shadow-md transition-all flex flex-col justify-between overflow-hidden group"
        :class="isActivityRejected(activity)
          ? 'border-rose-200 hover:border-rose-300'
          : isActivityApproved(activity)
          ? 'border-emerald-200 hover:border-emerald-300'
          : 'border-[#E0E7F1] hover:border-blue-300'"
      >
        <div class="p-5">
          <div class="flex items-start justify-between gap-2 mb-2">
            <div class="flex items-center gap-1.5 flex-wrap">
              <OrgBadge :org-id="activity.orgId" size="sm" />
              <span
                v-if="isActivityTaggedForOrg(activity, userOrg || selectedOrgFilter)"
                class="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200"
                title="Your organization was tagged in this event / DAD"
              >
                Tagged
              </span>
            </div>
            <!-- Non-clickable status badge: Rejected, Approved, Draft, or Pending -->
            <span
              class="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full select-none cursor-default"
              :class="isActivityRejected(activity)
                ? 'bg-rose-100 text-rose-800 border border-rose-300'
                : isActivityApproved(activity)
                ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                : isActivityDraft(activity)
                ? 'bg-slate-100 text-slate-700 border border-slate-300'
                : 'bg-amber-100 text-amber-800 border border-amber-200'"
            >
              <XCircle v-if="isActivityRejected(activity)" class="w-3 h-3 text-rose-600" />
              <CheckCircle2 v-else-if="isActivityApproved(activity)" class="w-3 h-3 text-emerald-600" />
              <FileEdit v-else-if="isActivityDraft(activity)" class="w-3 h-3 text-slate-500" />
              <Clock v-else class="w-3 h-3 text-amber-600" />
              <span>{{ isActivityRejected(activity) ? 'Rejected' : isActivityApproved(activity) ? 'Approved' : isActivityDraft(activity) ? 'Draft' : 'Pending' }}</span>
            </span>
          </div>

          <h3
            @click="emit('selectActivity', activity)"
            class="text-sm font-bold text-slate-900 hover:text-blue-700 cursor-pointer transition-colors leading-snug line-clamp-2"
          >
            {{ activity.title }}
          </h3>

          <p class="text-xs text-slate-500 mt-1.5 line-clamp-2 leading-relaxed">
            {{ activity.description }}
          </p>

          <!-- Embedded Form Submission Status Pills -->
          <div class="flex items-center gap-1.5 flex-wrap mt-3 pt-2.5 border-t border-slate-100">
            <span
              class="text-[10px] font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1"
              :class="activity.designForm?.isCompleted
                ? 'bg-teal-50 text-teal-800 border border-teal-200/70 font-bold'
                : 'bg-slate-100 text-slate-500'"
            >
              <FileText class="w-3 h-3 text-teal-600" v-if="activity.designForm?.isCompleted" />
              <span>Design: {{ activity.designForm?.isCompleted ? 'Submitted' : 'Pending' }}</span>
            </span>

            <span
              class="text-[10px] font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1"
              :class="activity.accomplishmentForm?.isCompleted
                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200/70 font-bold'
                : 'bg-slate-100 text-slate-500'"
            >
              <Award class="w-3 h-3 text-emerald-600" v-if="activity.accomplishmentForm?.isCompleted" />
              <span>Report: {{ activity.accomplishmentForm?.isCompleted ? 'Filed' : 'Pending' }}</span>
            </span>
          </div>

          <div class="space-y-1.5 mt-2.5 text-xs text-slate-600">
            <div class="flex items-center justify-between">
              <span class="text-slate-400">Date</span>
              <span class="font-medium text-slate-800">{{ activity.startDate }}</span>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-slate-400">Budget</span>
              <span class="font-bold text-teal-700">₱{{ (activity.budget ?? 0).toLocaleString() }}</span>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-slate-400">Venue</span>
              <span class="font-medium text-slate-700 truncate max-w-[140px]">{{ activity.venue }}</span>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-slate-400">Target Pax</span>
              <span class="font-medium text-slate-700">{{ activity.targetParticipants }} students</span>
            </div>
          </div>
        </div>

        <div class="px-5 py-3 bg-slate-50/80 border-t border-slate-100 flex items-center justify-between gap-2">
          <button
            @click="emit('selectActivity', activity)"
            class="btn-info btn-sm cursor-pointer w-full justify-center"
          >
            <FileText class="w-3.5 h-3.5" />
            <span>View Details</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Table Mode -->
    <div v-else class="bg-white rounded-2xl border border-[#E0E7F1] shadow-xs overflow-hidden">
      <!-- Swipe Helper Indicator (Dual-screen / narrow viewports) -->
      <div class="xl:hidden px-3.5 py-1.5 bg-blue-50/90 text-blue-900 border-b border-blue-100 text-xs font-semibold flex items-center justify-between gap-2">
        <span class="inline-flex items-center gap-1.5 min-w-0">
          <ArrowLeftRight class="w-3.5 h-3.5 text-blue-700 shrink-0" />
          <span class="truncate">Swipe horizontally to view all columns</span>
        </span>
        <span class="text-[10px] bg-blue-200/80 px-2 py-0.5 rounded-full text-blue-950 font-bold shrink-0">7 Columns</span>
      </div>

      <div class="overflow-x-auto w-full touch-scroll">
        <table class="w-full text-left text-xs min-w-[700px]">
        <thead class="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase tracking-wider font-semibold">
          <tr>
            <th class="p-3.5">Code & Title</th>
            <th class="p-3.5">Org</th>
            <th class="p-3.5">Timeline</th>
            <th class="p-3.5">Venue</th>
            <th class="p-3.5">Budget</th>
            <th class="p-3.5">Status</th>
            <th class="p-3.5 text-right">Actions</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          <tr 
            v-for="activity in filtered" 
            :key="activity.id" 
            class="transition-colors"
            :class="isActivityRejected(activity)
              ? 'bg-rose-50/25 hover:bg-rose-50/60'
              : isActivityApproved(activity)
              ? 'bg-emerald-50/20 hover:bg-emerald-50/50'
              : 'hover:bg-slate-50/60'"
          >
            <td class="p-3.5 max-w-xs">
              <span class="text-[10px] text-slate-400 block">{{ activity.id }}</span>
              <span
                @click="emit('selectActivity', activity)"
                class="font-bold text-slate-900 hover:text-blue-700 cursor-pointer block truncate"
              >
                {{ activity.title }}
              </span>
            </td>
            <td class="p-3.5">
              <OrgBadge :org-id="activity.orgId" size="xs" />
            </td>
            <td class="p-3.5 text-slate-600 font-medium">
              {{ activity.startDate }}
            </td>
            <td class="p-3.5 text-slate-600 truncate max-w-[130px]">
              {{ activity.venue }}
            </td>
            <td class="p-3.5 font-bold text-blue-700">
              ₱{{ (activity.budget ?? 0).toLocaleString() }}
            </td>
            <td class="p-3.5">
              <!-- Non-clickable status badge -->
              <span
                class="text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-1 select-none cursor-default"
                :class="isActivityRejected(activity)
                  ? 'bg-rose-100 text-rose-800 border border-rose-300'
                  : isActivityApproved(activity)
                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                  : isActivityDraft(activity)
                  ? 'bg-slate-100 text-slate-700 border border-slate-300'
                  : 'bg-amber-100 text-amber-800 border border-amber-200'"
              >
                <XCircle v-if="isActivityRejected(activity)" class="w-3 h-3 text-rose-600" />
                <CheckCircle2 v-else-if="isActivityApproved(activity)" class="w-3 h-3 text-emerald-600" />
                <FileEdit v-else-if="isActivityDraft(activity)" class="w-3 h-3 text-slate-500" />
                <Clock v-else class="w-3 h-3 text-amber-600" />
                <span>{{ isActivityRejected(activity) ? 'Rejected' : isActivityApproved(activity) ? 'Approved' : isActivityDraft(activity) ? 'Draft' : 'Pending' }}</span>
              </span>
            </td>
            <td class="p-3.5 text-right space-x-2 whitespace-nowrap">
              <button
                @click="emit('selectActivity', activity)"
                class="btn-info btn-sm cursor-pointer"
              >
                <FileText class="w-3.5 h-3.5" />
                <span>View Details</span>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</div>
</template>
