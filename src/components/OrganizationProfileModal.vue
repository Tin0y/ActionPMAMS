<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { StudentOrganization, OrganizationMember, OrganizationAttachment, UserAccount } from '../types';
import { ORG_COLORS } from '../data/initialData';
import { isSameOrg } from '../utils/organizationUtils';
import { 
  X, 
  Building2, 
  Info, 
  Users, 
  Paperclip, 
  Download, 
  Search, 
  CheckCircle2, 
  Calendar, 
  Target, 
  Mail, 
  Phone, 
  UserCheck, 
  FileText,
  ShieldCheck,
  Eye,
  Layers
} from 'lucide-vue-next';
import { buildFileActionUrl, isImageAttachment } from '../services/fileService';
import AttachmentPreviewModal from './AttachmentPreviewModal.vue';

const props = withDefaults(
  defineProps<{
    isOpen: boolean;
    organization: StudentOrganization | null;
    currentUser?: UserAccount | null;
  }>(),
  {
    currentUser: null
  }
);

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'showToast', title: string, message?: string, type?: 'success' | 'info' | 'warning'): void;
}>();

const activeTab = ref<'overview' | 'members' | 'attachments'>('overview');
const searchMemberQuery = ref<string>('');
const activeMemberSubOrgTab = ref<string>('ALL');

// Organization-based access verification:
// Own Organization (primary or additional) -> Full access to Overview, Members, and Attachments
// Other Organization -> Overview only (Members and Attachments completely hidden)
const canAccessProtected = computed<boolean>(() => {
  if (!props.organization) return false;
  const user = props.currentUser;
  if (!user) return false;
  const role = user.activeRole || user.role;
  if (role === 'ROLE_ADMIN' || role === 'System Administrator' || role === 'ROLE_OSD' || role === 'ROLE_OVCSAS') {
    return true;
  }
  if (role === 'ROLE_DEAN') {
    const college = user.collegeId || user.orgId || '';
    if (Boolean(college) && isSameOrg(college, props.organization.id)) return true;
  }
  if (user.orgId && !['ALL', 'ADMIN', 'COLLEGE'].includes(user.orgId.toUpperCase())) {
    if (isSameOrg(user.orgId, props.organization.id)) return true;
  }
  if (Array.isArray(user.additionalOrganizations)) {
    return user.additionalOrganizations.some(
      a => isSameOrg(a.orgId, props.organization!.id) || isSameOrg(a.actualOrg, props.organization!.id)
    );
  }
  return false;
});

// Guard activeTab & reset sub-org filter when switching organization
watch(
  [() => props.organization, canAccessProtected],
  () => {
    activeMemberSubOrgTab.value = 'ALL';
    if (!canAccessProtected.value) {
      activeTab.value = 'overview';
    }
  },
  { immediate: true }
);

const orgSubOrgs = computed<string[]>(() => {
  const list = props.organization?.subOrgs;
  if (!Array.isArray(list)) return [];
  return Array.from(new Set(list.map(s => String(s || '').trim()).filter(Boolean)));
});

// Organization members list from actual organization record
const defaultMembers = computed<OrganizationMember[]>(() => {
  if (!canAccessProtected.value) return [];
  if (!props.organization) return [];
  return props.organization.membersList && props.organization.membersList.length > 0
    ? props.organization.membersList
    : [];
});

const getMemberSubOrgKey = (m: OrganizationMember): string => {
  const raw = (m.subOrg || '').trim();
  if (!raw) return 'PARENT';
  if (props.organization && (isSameOrg(raw, props.organization.id) || isSameOrg(raw, props.organization.acronym))) {
    return 'PARENT';
  }
  return raw;
};

const getMemberCountForSubOrgTab = (tabKey: string): number => {
  if (tabKey === 'ALL') return defaultMembers.value.length;
  return defaultMembers.value.filter(m => getMemberSubOrgKey(m).toLowerCase() === tabKey.toLowerCase()).length;
};

// Filtered members by sub-organization tab and search query
const filteredMembers = computed(() => {
  let list = defaultMembers.value;
  if (activeMemberSubOrgTab.value !== 'ALL') {
    const targetTab = activeMemberSubOrgTab.value.toLowerCase();
    list = list.filter(m => getMemberSubOrgKey(m).toLowerCase() === targetTab);
  }
  const q = (searchMemberQuery.value || '').trim().toLowerCase();
  if (!q) return list;
  return list.filter(m => 
    (m.fullName || (m as any).name || '').toLowerCase().includes(q) || 
    (m.email || '').toLowerCase().includes(q) ||
    (m.contactNumber || '').includes(q) ||
    (m.role || (m as any).position || '').toLowerCase().includes(q) ||
    (m.subOrg || '').toLowerCase().includes(q)
  );
});

// Default objectives if org.objectives is empty
const defaultObjectives = computed<string[]>(() => {
  if (!props.organization) return [];
  if (props.organization.objectives && props.organization.objectives.length > 0) {
    return props.organization.objectives;
  }
  return [
    `Represent and support the academic welfare and student concerns of all member students in ${props.organization.name}.`,
    `Implement approved action plan activities, student seminars, leadership workshops, and community outreach projects.`,
    `Maintain transparent financial records, active meeting records, and collaboration with the Office of Student Development.`,
    `Support student skills development, academic training, and organization activities across member courses.`
  ];
});

const sanitizePdfText = (input: string) =>
  input.replace(/[^\x20-\x7E]/g, ' ').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

const buildFallbackPdfBlob = (fileName: string, orgName: string, attachment: OrganizationAttachment): Blob => {
  const safeTitle = sanitizePdfText(fileName);
  const safeOrg = sanitizePdfText(orgName || 'Student Organization');
  const safeMeta = sanitizePdfText(`Format: ${attachment.type} | Size: ${attachment.fileSize} | Uploaded: ${attachment.uploadDate}`);
  const streamContent = `BT\n/F1 14 Tf\n50 750 Td\n(${safeOrg} - Official Attachment) Tj\n0 -28 Td\n/F1 12 Tf\n(Document: ${safeTitle}) Tj\n0 -20 Td\n(${safeMeta}) Tj\nET`;

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${streamContent.length} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  const header = '%PDF-1.4\n';
  const offsets: number[] = [];
  let body = '';
  let currentOffset = header.length;

  for (const obj of objects) {
    offsets.push(currentOffset);
    body += obj;
    currentOffset += obj.length;
  }

  const xrefStart = currentOffset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return new Blob([header + body + xref + trailer], { type: 'application/pdf' });
};

const previewingAttachment = ref<OrganizationAttachment | null>(null);

const handlePreviewFile = (attachment: OrganizationAttachment) => {
  if (!canAccessProtected.value) {
    emit('showToast', 'Access Denied', 'You do not have permission to view attachments for this organization.', 'warning');
    return;
  }
  if (!attachment.fileUrl) {
    emit('showToast', 'Preview Unavailable', 'No file URL is associated with this attachment.', 'warning');
    return;
  }
  previewingAttachment.value = attachment;
};

const handleDownloadFile = (attachment: OrganizationAttachment) => {
  if (!canAccessProtected.value) {
    emit('showToast', 'Access Denied', 'You do not have permission to download attachments for this organization.', 'warning');
    return;
  }
  const fileName = attachment.title || 'document.pdf';
  const isPdf = attachment.type === 'PDF' || fileName.toLowerCase().endsWith('.pdf');

  if (attachment.fileUrl) {
    const a = document.createElement('a');
    a.href = buildFileActionUrl(attachment.fileUrl, true);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } else {
    const blob = isPdf
      ? buildFallbackPdfBlob(fileName, props.organization?.name || 'Organization', attachment)
      : new Blob([`Official Document Record: ${fileName}\nOrganization: ${props.organization?.name || ''}\nUploaded: ${attachment.uploadDate}`], {
          type: attachment.mimeType || 'text/plain;charset=utf-8'
        });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  emit('showToast', 'Download Started', `Downloading ${fileName}...`, 'success');
};
</script>

<template>
  <div v-if="isOpen && organization">
    <!-- Backdrop Overlay -->
    <div
      class="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-2 sm:p-4 bg-slate-950/70 backdrop-blur-xs overflow-y-auto"
      @click.self="emit('close')"
    >
      <!-- Main Profile Modal Container -->
      <div class="bg-white rounded-2xl max-w-3xl w-full shadow-2xl border border-slate-200 overflow-hidden my-4 animate-in fade-in zoom-in-95 duration-200 flex flex-col max-h-[92vh]">
        
        <!-- Top Modal Header Banner -->
        <div class="px-6 py-5 bg-slate-900 text-white border-b border-slate-800 relative">
          <div class="flex items-start justify-between gap-4">
            <div class="flex items-center gap-3.5">
              <div 
                class="h-12 rounded-xl font-black flex items-center justify-center shrink-0 shadow-sm border overflow-hidden"
                :class="organization.logo && (organization.logo.startsWith('data:image/') || organization.logo.startsWith('http') || organization.logo.startsWith('/'))
                  ? 'w-12 bg-white border-white/30'
                  : [
                      'min-w-12 px-2.5 whitespace-nowrap',
                      ORG_COLORS[organization.id]?.badgeBg || 'bg-blue-50', 
                      ORG_COLORS[organization.id]?.badgeText || 'text-blue-700',
                      ORG_COLORS[organization.id]?.badgeBorder || 'border-blue-300',
                      organization.acronym.length > 6 ? 'text-[10px] tracking-tight' : organization.acronym.length > 4 ? 'text-xs tracking-tight' : 'text-sm tracking-wider'
                    ]"
              >
                <img
                  v-if="organization.logo && (organization.logo.startsWith('data:image/') || organization.logo.startsWith('http') || organization.logo.startsWith('/'))"
                  :src="organization.logo"
                  :alt="organization.name"
                  class="w-full h-full object-contain p-1"
                />
                <span v-else>{{ organization.acronym }}</span>
              </div>
              <div>
                <div class="flex items-center gap-2 mb-1 flex-wrap">
                  <span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-blue-500/20 text-blue-300 border border-blue-500/30">
                    {{ organization.registeredNumber }}
                  </span>
                  <span class="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                    {{ organization.status }}
                  </span>
                </div>
                <h2 class="text-base sm:text-lg font-extrabold text-white leading-tight">
                  {{ organization.name }}
                </h2>
              </div>
            </div>

            <button
              @click="emit('close')"
              title="Close Profile"
              class="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
            >
              <X class="w-5 h-5" />
            </button>
          </div>
        </div>

        <!-- 3-Tab Header Bar -->
        <div class="bg-slate-50 border-b border-slate-200/90 px-6 shrink-0 flex items-center gap-2">
          <!-- Overview Tab -->
          <button
            @click="activeTab = 'overview'"
            class="py-3 px-4 text-xs font-bold transition-all border-b-2 cursor-pointer flex items-center gap-2"
            :class="activeTab === 'overview'
              ? 'border-blue-900 text-blue-900 font-extrabold'
              : 'border-transparent text-slate-500 hover:text-slate-800'"
          >
            <Info class="w-4 h-4" />
            <span>Overview</span>
          </button>

          <!-- Members Tab (Only visible for authorized organization members/admins) -->
          <button
            v-if="canAccessProtected"
            @click="activeTab = 'members'"
            class="py-3 px-4 text-xs font-bold transition-all border-b-2 cursor-pointer flex items-center gap-2"
            :class="activeTab === 'members'
              ? 'border-blue-900 text-blue-900 font-extrabold'
              : 'border-transparent text-slate-500 hover:text-slate-800'"
          >
            <Users class="w-4 h-4" />
            <span>Members</span>
            <span 
              class="px-1.5 py-0.5 rounded-full text-[10px] font-bold"
              :class="activeTab === 'members' ? 'bg-blue-100 text-blue-900' : 'bg-slate-200 text-slate-600'"
            >
              {{ defaultMembers.length }}
            </span>
          </button>

          <!-- Attachments Tab (Only visible for authorized organization members/admins) -->
          <button
            v-if="canAccessProtected"
            @click="activeTab = 'attachments'"
            class="py-3 px-4 text-xs font-bold transition-all border-b-2 cursor-pointer flex items-center gap-2"
            :class="activeTab === 'attachments'
              ? 'border-blue-900 text-blue-900 font-extrabold'
              : 'border-transparent text-slate-500 hover:text-slate-800'"
          >
            <Paperclip class="w-4 h-4" />
            <span>Attachments</span>
            <span 
              class="px-1.5 py-0.5 rounded-full text-[10px] font-bold"
              :class="activeTab === 'attachments' ? 'bg-blue-100 text-blue-900' : 'bg-slate-200 text-slate-600'"
            >
              {{ organization.attachments?.length || 0 }}
            </span>
          </button>
        </div>

        <!-- Modal Body Content -->
        <div class="p-6 overflow-y-auto flex-1 text-slate-800 space-y-5">

          <!-- ==================== TAB 1: OVERVIEW ==================== -->
          <div v-if="activeTab === 'overview'" class="space-y-5 animate-in fade-in duration-200">
            <!-- Basic Details Card Grid -->
            <div class="bg-slate-50/80 border border-slate-200/90 rounded-2xl p-4 sm:p-5 space-y-4">
              <div class="flex items-center gap-2 border-b border-slate-200/80 pb-3">
                <Building2 class="w-5 h-5 text-blue-900" />
                <h3 class="text-sm font-extrabold text-slate-900 uppercase tracking-wider">
                  Organization Specification Details
                </h3>
              </div>

              <div class="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <!-- 1. Name of the Organization -->
                <div class="space-y-1">
                  <span class="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                    Name of the Organization
                  </span>
                  <strong class="text-sm font-extrabold text-slate-900 block leading-snug">
                    {{ organization.name }}
                  </strong>
                </div>

                <!-- 2. Registration Number -->
                <div class="space-y-1">
                  <span class="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                    Registration Number
                  </span>
                  <strong class="text-xs sm:text-sm font-extrabold text-blue-900 block bg-white px-3 py-1.5 rounded-lg border border-slate-200/80">
                    {{ organization.registeredNumber }}
                  </strong>
                </div>

                <!-- 3. Date of Application -->
                <div class="space-y-1">
                  <span class="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                    Date of Application
                  </span>
                  <span class="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <Calendar class="w-3.5 h-3.5 text-blue-600" />
                    <span>{{ organization.dateOfApplication || 'October 12, 2025' }}</span>
                  </span>
                </div>

                <!-- 4. Nature of Organization -->
                <div class="space-y-1">
                  <span class="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                    Nature of Organization
                  </span>
                  <span class="text-xs font-semibold text-slate-800 block bg-white px-3 py-1.5 rounded-lg border border-slate-200/80">
                    {{ organization.nature }}
                  </span>
                </div>

                <!-- 5. Registered Sub-Organizations (only shown when registered) -->
                <div v-if="orgSubOrgs.length > 0" class="md:col-span-2 space-y-1.5 pt-1">
                  <span class="text-[11px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                    <Layers class="w-3.5 h-3.5 text-indigo-600" />
                    <span>Registered Sub-Organizations ({{ orgSubOrgs.length }})</span>
                  </span>
                  <div class="flex flex-wrap gap-1.5 bg-white p-2.5 rounded-xl border border-slate-200/80">
                    <span
                      v-for="sub in orgSubOrgs"
                      :key="sub"
                      class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-indigo-50 text-indigo-800 border border-indigo-200"
                    >
                      <Layers class="w-3 h-3 text-indigo-500" />
                      <span>{{ sub }}</span>
                    </span>
                  </div>
                </div>
              </div>

            </div>

            <!-- 5. Objectives of the Organization -->
            <div class="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-2xs space-y-3">
              <div class="flex items-center gap-2 border-b border-slate-100 pb-2.5">
                <Target class="w-5 h-5 text-blue-900" />
                <h4 class="text-sm font-extrabold text-slate-900">Objectives of the Organization</h4>
              </div>

              <div class="space-y-2.5 text-xs">
                <div 
                  v-for="(obj, idx) in defaultObjectives" 
                  :key="idx"
                  class="flex items-start gap-2.5 text-slate-700 bg-slate-50/70 p-3 rounded-xl border border-slate-200/60"
                >
                  <CheckCircle2 class="w-4 h-4 text-blue-900 shrink-0 mt-0.5" />
                  <span class="leading-relaxed font-medium">{{ obj }}</span>
                </div>
              </div>
            </div>
          </div>


          <!-- ==================== TAB 2: MEMBERS ==================== -->
          <div v-else-if="activeTab === 'members' && canAccessProtected" class="space-y-4 animate-in fade-in duration-200">
            <!-- Top Controls Header -->
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h4 class="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                  <Users class="w-4 h-4 text-blue-900" />
                  <span>Organization Roster & Contact Directory</span>
                </h4>
                <p class="text-xs text-slate-500">
                  Full names, contact numbers, and email addresses for organization members
                </p>
              </div>

              <!-- Search Member Input -->
              <div class="relative w-full sm:w-64">
                <Search class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  v-model="searchMemberQuery"
                  placeholder="Filter by name, email..."
                  class="w-full pl-9 pr-8 py-1.5 text-xs border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-900 bg-white"
                />
                <button
                  v-if="searchMemberQuery"
                  type="button"
                  @click="searchMemberQuery = ''"
                  aria-label="Clear search"
                  class="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 rounded-md hover:bg-slate-200/60 transition cursor-pointer"
                >
                  <X class="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <!-- Sub-Organization Tab Filter Bar (shown when organization has sub-organizations) -->
            <div v-if="orgSubOrgs.length > 0" class="flex items-center gap-1.5 flex-wrap bg-slate-50/90 p-1.5 rounded-xl border border-slate-200/90">
              <button
                type="button"
                @click="activeMemberSubOrgTab = 'ALL'"
                class="px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1.5"
                :class="activeMemberSubOrgTab === 'ALL'
                  ? 'bg-blue-900 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white'"
              >
                <span>All</span>
                <span
                  class="px-1.5 py-0.2 rounded-full text-[10px]"
                  :class="activeMemberSubOrgTab === 'ALL' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'"
                >{{ getMemberCountForSubOrgTab('ALL') }}</span>
              </button>

              <button
                type="button"
                @click="activeMemberSubOrgTab = 'PARENT'"
                class="px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1.5"
                :class="activeMemberSubOrgTab === 'PARENT'
                  ? 'bg-blue-900 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-white'"
              >
                <span>{{ organization.acronym }}</span>
                <span
                  class="px-1.5 py-0.2 rounded-full text-[10px]"
                  :class="activeMemberSubOrgTab === 'PARENT' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'"
                >{{ getMemberCountForSubOrgTab('PARENT') }}</span>
              </button>

              <button
                v-for="sub in orgSubOrgs"
                :key="`profile-subtab-${sub}`"
                type="button"
                @click="activeMemberSubOrgTab = sub"
                class="px-3 py-1.5 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1.5"
                :class="activeMemberSubOrgTab === sub
                  ? 'bg-indigo-700 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-indigo-800 hover:bg-white'"
              >
                <Layers class="w-3 h-3 opacity-80" />
                <span>{{ sub }}</span>
                <span
                  class="px-1.5 py-0.2 rounded-full text-[10px]"
                  :class="activeMemberSubOrgTab === sub ? 'bg-white/20 text-white' : 'bg-indigo-100 text-indigo-800'"
                >{{ getMemberCountForSubOrgTab(sub) }}</span>
              </button>
            </div>

            <!-- Members Table -->
            <div class="overflow-x-auto border border-slate-200 rounded-2xl bg-white shadow-2xs">
              <table class="w-full text-left text-xs">
                <thead class="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th class="p-3">Full Name</th>
                    <th v-if="orgSubOrgs.length > 0" class="p-3">Organization</th>
                    <th class="p-3">Contact Number</th>
                    <th class="p-3">Email Address</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                  <tr v-if="filteredMembers.length === 0">
                    <td :colspan="orgSubOrgs.length > 0 ? 4 : 3" class="p-6 text-center text-slate-400 text-xs">
                      No members found for this selection.
                    </td>
                  </tr>
                  <tr 
                    v-for="member in filteredMembers" 
                    :key="member.id"
                    class="hover:bg-slate-50/70 transition-colors"
                  >
                    <!-- Full Name & Role -->
                    <td class="p-3">
                      <div class="flex items-center gap-2.5">
                        <div class="w-7 h-7 rounded-full bg-blue-100 text-blue-900 flex items-center justify-center font-bold text-xs shrink-0">
                          {{ member.fullName.charAt(0) }}
                        </div>
                        <div class="min-w-0">
                          <span class="font-bold text-slate-900 text-xs block">{{ member.fullName }}</span>
                          <span v-if="member.role" class="text-[10px] text-slate-500 font-medium block">{{ member.role }}</span>
                        </div>
                      </div>
                    </td>

                    <!-- Sub-Organization Badge (when org has sub-orgs) -->
                    <td v-if="orgSubOrgs.length > 0" class="p-3">
                      <span
                        class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold border"
                        :class="getMemberSubOrgKey(member) === 'PARENT'
                          ? 'bg-blue-50 text-blue-800 border-blue-200'
                          : 'bg-indigo-50 text-indigo-800 border-indigo-200'"
                      >
                        {{ getMemberSubOrgKey(member) === 'PARENT' ? organization.acronym : member.subOrg }}
                      </span>
                    </td>

                    <!-- Contact Number -->
                    <td class="p-3 text-slate-700 text-xs">
                      <div class="flex items-center gap-1.5">
                        <Phone class="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{{ member.contactNumber || '—' }}</span>
                      </div>
                    </td>

                    <!-- Email Address -->
                    <td class="p-3 font-medium text-slate-800 text-xs">
                      <div class="flex items-center gap-1.5">
                        <Mail class="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span class="text-blue-900 underline">{{ member.email }}</span>
                      </div>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>


          <!-- ==================== TAB 3: ATTACHMENTS ==================== -->
          <div v-else-if="activeTab === 'attachments' && canAccessProtected" class="space-y-4 animate-in fade-in duration-200">
            <div class="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h4 class="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                  <Paperclip class="w-4 h-4 text-blue-900" />
                  <span>Attached Accreditation Documents</span>
                </h4>
                <p class="text-xs text-slate-500">
                  Official university filings, constitutions, and audit reports
                </p>
              </div>

              <span class="text-xs font-bold text-blue-900 bg-blue-50 px-2.5 py-1 rounded-lg border border-blue-200">
                {{ organization.attachments?.length || 0 }} Attached Files
              </span>
            </div>

            <!-- Attachments List -->
            <div v-if="organization.attachments && organization.attachments.length > 0" class="space-y-3">
              <div 
                v-for="att in organization.attachments" 
                :key="att.id"
                class="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-slate-50/80 rounded-2xl border border-slate-200/90 hover:border-blue-300 hover:bg-white transition-all shadow-2xs gap-3"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <div class="w-10 h-10 rounded-xl bg-blue-100 text-blue-900 flex items-center justify-center font-bold shrink-0 overflow-hidden">
                    <img
                      v-if="att.fileUrl && isImageAttachment(att.title, att.mimeType)"
                      :src="att.fileUrl"
                      :alt="att.title"
                      class="w-full h-full object-cover"
                    />
                    <FileText v-else class="w-5 h-5" />
                  </div>

                  <div class="min-w-0">
                    <h5 class="text-xs font-bold text-slate-900 leading-snug truncate">
                      {{ att.title }}
                    </h5>
                    <div class="flex items-center gap-3 mt-1 text-[11px] text-slate-500 flex-wrap">
                      <span>Format: <strong class="text-slate-700">{{ att.type }}</strong></span>
                      <span>Size: <strong class="text-slate-700">{{ att.fileSize }}</strong></span>
                      <span>Uploaded: <strong class="text-slate-700">{{ att.uploadDate }}</strong></span>
                    </div>
                  </div>
                </div>

                <!-- View & Download Buttons -->
                <div class="flex items-center gap-2 shrink-0 self-start sm:self-auto">
                  <button
                    v-if="att.fileUrl"
                    type="button"
                    @click="handlePreviewFile(att)"
                    class="btn-secondary btn-sm cursor-pointer"
                    title="Preview file"
                  >
                    <Eye class="w-3.5 h-3.5 text-slate-600" />
                    <span>View</span>
                  </button>
                  <button
                    @click="handleDownloadFile(att)"
                    class="btn-secondary btn-sm cursor-pointer"
                  >
                    <Download class="w-4 h-4 text-blue-600" />
                    <span>Download</span>
                  </button>
                </div>
              </div>
            </div>

            <!-- Fallback if no attachments -->
            <div v-else class="p-8 text-center text-slate-400 bg-slate-50 rounded-2xl border border-dashed border-slate-300">
              <Paperclip class="w-8 h-8 mx-auto text-slate-300 mb-2" />
              <p class="text-xs font-bold text-slate-700">No Attachments Available</p>
              <p class="text-[11px] text-slate-500 mt-0.5">No files attached to this organization record.</p>
            </div>
          </div>

        </div>

        <!-- Modal Footer Bar -->
        <div class="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
          <span class="text-[11px] text-slate-400">
            Institutional Registry • MSUN Student Affairs
          </span>
          <button
            @click="emit('close')"
            class="btn-secondary btn-sm cursor-pointer"
          >
            Close Profile
          </button>
        </div>

      </div>
    </div>

    <AttachmentPreviewModal
      :is-open="Boolean(previewingAttachment)"
      :title="previewingAttachment?.title || 'Attachment'"
      :file-url="previewingAttachment?.fileUrl || ''"
      :mime-type="previewingAttachment?.mimeType"
      :file-size="previewingAttachment?.fileSize"
      :upload-date="previewingAttachment?.uploadDate"
      @close="previewingAttachment = null"
    />
  </div>
</template>
