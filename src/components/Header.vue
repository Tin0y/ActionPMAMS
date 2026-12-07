<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { ModuleType, UserAccount, UserRole, formatUserRole, AppNotification, SentEmail } from '../types';
import {
  getAccountDisplayRole,
  getUserAssignedRoles,
  getUserSwitchableContexts,
  isWorkspaceContextActive,
  formatRoleLabel,
  normalizeCanonicalRole,
  type UserWorkspaceContext
} from '../utils/organizationUtils';
import { Menu, ChevronDown, Building2, UserCheck, Check, Search, Sparkles, ArrowRight, Bell, User, ShieldCheck, LogOut, Settings } from 'lucide-vue-next';
import { getOrgTheme } from '../data/initialData';
import { notificationService } from '../services/notificationService';
import { isCustomAvatarUrl } from '../services/auth';
import NotificationMenu from './NotificationMenu.vue';

const props = defineProps<{
  currentModule: ModuleType;
  pendingApprovalCount: number;
  isSidebarOpen?: boolean;
  currentUser?: UserAccount;
  userAccounts?: UserAccount[];
}>();

const emit = defineEmits<{
  (e: 'selectModule', module: ModuleType): void;
  (e: 'quickAddActivity'): void;
  (e: 'toggleSidebar'): void;
  (e: 'switchRole', target: UserRole | { role: UserRole; orgId?: string; actualOrg?: string; label?: string }): void;
  (e: 'logout'): void;
  (e: 'openLanding'): void;
  (e: 'openProfile'): void;
  (e: 'openActivity', activityId: string): void;
  (e: 'openEmailInbox', emailId?: string): void;
}>();

const isUserMenuOpen = ref(false);
const isNotificationOpen = ref(false);

const assignedRoles = computed<UserRole[]>(() => {
  return getUserAssignedRoles(props.currentUser);
});

const switchableContexts = computed<UserWorkspaceContext[]>(() => {
  return getUserSwitchableContexts(props.currentUser);
});

const hasMultipleContexts = computed<boolean>(() => {
  return switchableContexts.value.length >= 2;
});

const currentActiveRole = computed<string>(() => {
  const raw = props.currentUser?.activeRole || props.currentUser?.role || '';
  return normalizeCanonicalRole(raw) || raw;
});

const currentActiveContext = computed<UserWorkspaceContext | undefined>(() => {
  return switchableContexts.value.find(ctx => isWorkspaceContextActive(props.currentUser, ctx)) || switchableContexts.value[0];
});

const activeHeaderSubtitle = computed<string>(() => {
  const ctx = currentActiveContext.value;
  if (ctx && ctx.actualOrg && !['ADMIN', 'ALL', 'COLLEGE', 'NOT AFFILIATED'].includes(ctx.actualOrg.toUpperCase())) {
    return `${ctx.actualOrg} • ${ctx.displayRole}`;
  }
  return formatRoleLabel(currentActiveRole.value);
});

const handleContextSwitch = (ctx: UserWorkspaceContext) => {
  if (isWorkspaceContextActive(props.currentUser, ctx)) {
    isUserMenuOpen.value = false;
    return;
  }
  emit('switchRole', {
    role: ctx.role,
    orgId: ctx.orgId,
    actualOrg: ctx.actualOrg,
    label: ctx.label
  });
  isUserMenuOpen.value = false;
};
const notifications = ref<AppNotification[]>(notificationService.getNotifications(props.currentUser));
const emails = ref<SentEmail[]>(notificationService.getEmails(props.currentUser));

const refreshNotifications = () => {
  notifications.value = [...notificationService.getNotifications(props.currentUser)];
  emails.value = [...notificationService.getEmails(props.currentUser)];
};

watch(() => props.currentUser, () => {
  refreshNotifications();
}, { deep: true, immediate: true });

const unreadCount = computed(() => {
  return notifications.value.filter((n) => !n.isRead).length;
});

const unreadEmailCount = computed(() => {
  return emails.value.filter((e) => !e.isRead).length;
});

const handleMarkAsRead = (id: string) => {
  notificationService.markNotificationAsRead(id);
  refreshNotifications();
};

const handleMarkAllAsRead = () => {
  notificationService.markAllNotificationsAsRead(props.currentUser);
  refreshNotifications();
};

const handleDeleteNotification = (id: string) => {
  notificationService.deleteNotification(id);
  refreshNotifications();
};
const userMenuSearch = ref('');
const selectedAccountCategory = ref<'ALL' | 'OSD' | 'APPROVER' | 'ORG' | 'ADMIN'>('ALL');

// 1. System Administration: Accessible ONLY by System Administrator
const canAccessSystemAdmin = computed(() => {
  if (!props.currentUser) return false;
  return props.currentUser.role === 'ROLE_ADMIN' || props.currentUser.role === 'System Administrator';
});

// 2. Approval Management: Accessible ONLY by Reviewers and Approvers (Faculty Adviser, Dean, OSD, OVCSAS)
const canAccessApprovalManagement = computed(() => {
  if (!props.currentUser) return false;
  return [
    'ROLE_ADVISER',
    'ROLE_DEAN',
    'ROLE_OSD',
    'ROLE_OVCSAS',
    'Faculty Adviser',
    'Organization Adviser',
    'College Dean',
    'Dean / College Reviewer',
    'OSD Officer',
    'OSD Director',
    'OVCSAS Officer',
  ].includes(props.currentUser.role);
});

// 3. Activity Management: Accessible ONLY by Student Organizations
const canAccessActivityManagement = computed(() => {
  if (!props.currentUser) return false;
  return [
    'ROLE_ORGANIZATION',
    'Org President',
    'Org Treasurer'
  ].includes(props.currentUser.role);
});

const isOrgUser = computed(() => {
  return props.currentUser?.role === 'ROLE_ORGANIZATION' || props.currentUser?.role === 'Org President';
});

const filteredUserAccounts = computed(() => {
  const accounts = props.userAccounts || [];
  const q = userMenuSearch.value.trim().toLowerCase();
  
  return accounts.filter((acc) => {
    const matchesSearch = !q ||
      acc.name.toLowerCase().includes(q) ||
      acc.role.toLowerCase().includes(q) ||
      (acc.orgId && acc.orgId.toLowerCase().includes(q)) ||
      (acc.orgName && acc.orgName.toLowerCase().includes(q)) ||
      acc.email.toLowerCase().includes(q);

    if (!matchesSearch) return false;

    if (selectedAccountCategory.value === 'OSD') {
      return acc.role === 'ROLE_OSD' || acc.orgId === 'OSD' || acc.name.toLowerCase().includes('osd');
    }
    if (selectedAccountCategory.value === 'APPROVER') {
      return [
        'ROLE_ADVISER',
        'ROLE_DEAN',
        'ROLE_OSD',
        'ROLE_OVCSAS',
        'ROLE_OC',
        'Faculty Adviser',
        'Organization Adviser',
        'College Dean',
        'Dean / College Reviewer',
        'OSD Officer',
        'OSD Director',
        'OVCSAS Officer',
        'Office of the Chancellor',
            'Vice Chancellor / Chancellor'
      ].includes(acc.role);
    }
    if (selectedAccountCategory.value === 'ORG') {
      return ['ROLE_ORGANIZATION', 'Org President', 'Org Treasurer'].includes(acc.role);
    }
    if (selectedAccountCategory.value === 'ADMIN') {
      return acc.role === 'ROLE_ADMIN' || acc.role === 'System Administrator';
    }

    return true;
  });
});

const closeMenus = (e: MouseEvent) => {
  const target = e.target as HTMLElement;
  if (!target.closest('#user-profile-menu-container')) {
    isUserMenuOpen.value = false;
  }
  if (!target.closest('#notification-bell-container')) {
    isNotificationOpen.value = false;
  }
};

onMounted(() => {
  window.addEventListener('click', closeMenus);
  window.addEventListener('msun-notifications-updated', refreshNotifications);
  window.addEventListener('storage', refreshNotifications);
});

onUnmounted(() => {
  window.removeEventListener('click', closeMenus);
  window.removeEventListener('msun-notifications-updated', refreshNotifications);
  window.removeEventListener('storage', refreshNotifications);
});
</script>

<template>
  <header class="border-b border-[#28277d] bg-[#1b1a69] text-white shrink-0 z-40 shadow-md w-full pt-safe select-none">
    <div class="w-full px-3 sm:px-6 lg:px-8">
      <div class="flex items-center justify-between gap-2 h-16">
        <!-- Brand & Identity with Hamburger Menu Toggle -->
        <div class="flex items-center gap-1.5 sm:gap-3 min-w-0 flex-1">
          <!-- Hamburger Menu Toggle Button (44x44px touch target) -->
          <button
            type="button"
            @click="emit('toggleSidebar')"
            class="p-2.5 -ml-1.5 rounded-xl text-slate-200 hover:text-white hover:bg-white/10 active:bg-white/20 transition-colors cursor-pointer flex items-center justify-center min-w-[44px] min-h-[44px] shrink-0"
            title="Toggle sidebar navigation"
            aria-label="Toggle navigation menu"
          >
            <Menu class="w-5 h-5 text-slate-200" />
          </button>

          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2 min-w-0">
              <h1 class="text-sm sm:text-base font-black text-white tracking-tight leading-none truncate">
                Action Plan Monitoring and Management System
              </h1>
            </div>
          </div>
        </div>

        <!-- Right Action Icons: Notification Bell & User Profile (Image 1) -->
        <div class="flex items-center gap-1.5 sm:gap-3 relative shrink-0" id="user-profile-menu-container">
          <!-- Notification Bell Icon (Interactive with Menu & Dropdown) -->
          <div class="relative" id="notification-bell-container">
            <button
              type="button"
              @click.stop="isNotificationOpen = !isNotificationOpen"
              class="p-2.5 text-slate-200 hover:text-white hover:bg-white/10 active:bg-white/20 rounded-xl transition-colors cursor-pointer relative min-w-[44px] min-h-[44px] flex items-center justify-center"
              :class="{ 'bg-white/15 text-white': isNotificationOpen }"
              title="Notifications & Approval Alerts"
              aria-label="View notifications"
            >
              <Bell class="w-5 h-5 text-slate-200" />
              
              <!-- Unread Notification Badge (Image 1 match + Dynamic unread counter) -->
              <span 
                v-if="unreadCount > 0" 
                class="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black flex items-center justify-center ring-2 ring-[#1b1a69] shadow-xs"
              >
                {{ unreadCount > 9 ? '9+' : unreadCount }}
              </span>
            </button>

            <!-- Notifications Dropdown Menu -->
            <NotificationMenu
              v-if="isNotificationOpen"
              :notifications="notifications"
              :current-user="currentUser"
              :unread-email-count="unreadEmailCount"
              @close="isNotificationOpen = false"
              @mark-as-read="handleMarkAsRead"
              @mark-all-as-read="handleMarkAllAsRead"
              @delete-notification="handleDeleteNotification"
              @open-activity="emit('openActivity', $event)"
              @open-email-inbox="emit('openEmailInbox', $event)"
            />
          </div>

          <!-- User Profile Button (Toggles Profile Menu) -->
          <button
            type="button"
            @click.stop="isUserMenuOpen = !isUserMenuOpen"
            class="flex items-center gap-2.5 px-2.5 py-1.5 rounded-2xl hover:bg-white/10 transition-all text-left cursor-pointer group"
            :class="{ 'bg-white/15 ring-1 ring-white/20': isUserMenuOpen }"
            title="Account Profile & Role Settings"
            :aria-expanded="isUserMenuOpen"
          >
            <!-- Circular Avatar: Shows uploaded image if present, otherwise default silhouette -->
            <div class="w-9 h-9 rounded-full bg-blue-900/80 text-white flex items-center justify-center shrink-0 shadow-xs ring-1 ring-white/20 overflow-hidden">
              <img 
                v-if="isCustomAvatarUrl(currentUser?.avatar)"
                :src="currentUser!.avatar"
                :alt="currentUser?.name || 'User'"
                class="w-full h-full object-cover"
              />
              <User v-else class="w-5 h-5 text-white" />
            </div>

            <!-- User Text Stack (Responsive on small screens) -->
            <div class="text-left leading-tight hidden sm:block">
              <h4 class="font-extrabold text-white text-sm tracking-tight truncate max-w-[140px]">
                {{ currentUser?.name ? (currentUser.name.split(' ')[0] || 'User') : 'User' }}
              </h4>
              <p class="text-xs text-blue-200/80 font-medium truncate max-w-[160px]" :title="activeHeaderSubtitle">
                {{ activeHeaderSubtitle }}
              </p>
            </div>

            <ChevronDown class="w-4 h-4 text-slate-300 group-hover:translate-y-0.5 transition-transform" />
          </button>

          <!-- Account Profile & Multi-Role Menu Dropdown -->
          <div
            v-if="isUserMenuOpen"
            class="absolute right-0 top-full mt-2 w-72 sm:w-80 bg-white rounded-2xl shadow-2xl border border-slate-200 z-50 overflow-hidden text-slate-900 animate-in fade-in zoom-in-95 duration-150 text-left"
          >
            <!-- User Summary Header -->
            <div class="p-4 bg-slate-50 border-b border-slate-100 flex items-center gap-3">
              <div class="w-11 h-11 rounded-full bg-slate-950 text-white flex items-center justify-center shrink-0 shadow-xs overflow-hidden ring-2 ring-blue-100 font-bold text-sm">
                <img
                  v-if="isCustomAvatarUrl(currentUser?.avatar)"
                  :src="currentUser!.avatar"
                  :alt="currentUser?.name || 'User'"
                  class="w-full h-full object-cover"
                />
                <User v-else class="w-5 h-5 text-white" />
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5">
                  <h4 class="font-black text-slate-950 text-sm truncate leading-snug">
                    {{ currentUser?.name || 'User Account' }}
                  </h4>
                </div>
                <p v-if="currentUser?.username" class="text-[11px] font-mono text-blue-700 font-bold leading-tight">
                  @{{ currentUser.username }}
                </p>
                <p class="text-[11px] text-slate-500 truncate leading-tight mt-0.5">
                  {{ currentUser?.email }}
                </p>
              </div>
            </div>

            <!-- Current Active Role & Organization Banner -->
            <div class="px-4 py-2.5 bg-blue-50/60 border-b border-blue-100 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <span class="text-[10px] uppercase font-black text-blue-600 tracking-wider block">Active View</span>
                <span class="text-xs font-black text-blue-950 truncate block">
                  {{ currentActiveContext?.label || formatRoleLabel(currentActiveRole) }}
                </span>
                <span
                  v-if="currentActiveContext && currentActiveContext.label !== currentActiveContext.subtitle"
                  class="text-[10px] font-semibold text-blue-700/80 truncate block"
                >
                  {{ currentActiveContext.subtitle }}
                </span>
              </div>
              <span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-blue-600 text-white shrink-0 shadow-2xs">
                Active
              </span>
            </div>

            <!-- ========================================================================= -->
            <!-- SWITCH VIEW / ORGANIZATION / ROLE SECTION (>= 2 assigned orgs or roles)  -->
            <!-- ========================================================================= -->
            <div v-if="hasMultipleContexts" class="border-b border-slate-100">
              <div class="px-4 py-2 bg-slate-100/70 flex items-center justify-between">
                <div class="flex items-center gap-1.5 text-slate-700">
                  <ShieldCheck class="w-3.5 h-3.5 text-blue-600" />
                  <span class="text-[11px] font-black uppercase tracking-wider text-slate-600">Switch Organization / Role</span>
                </div>
                <span class="text-[10px] font-bold px-1.5 py-0.2 rounded bg-white text-slate-600 border border-slate-200">
                  {{ switchableContexts.length }} Views
                </span>
              </div>

              <div class="p-2 space-y-1 max-h-56 overflow-y-auto">
                <button
                  v-for="ctx in switchableContexts"
                  :key="ctx.key"
                  type="button"
                  @click="handleContextSwitch(ctx)"
                  class="w-full text-left px-3 py-2 rounded-xl transition-all flex items-center justify-between gap-2 cursor-pointer text-xs group"
                  :class="isWorkspaceContextActive(currentUser, ctx)
                    ? 'bg-blue-50 border border-blue-200 text-blue-950 font-bold cursor-default' 
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-950 font-medium'"
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span
                      class="w-2 h-2 rounded-full shrink-0"
                      :class="isWorkspaceContextActive(currentUser, ctx) ? 'bg-blue-600 ring-2 ring-blue-300' : 'bg-slate-300'"
                    ></span>
                    <div class="min-w-0">
                      <span class="truncate block leading-tight">{{ ctx.label }}</span>
                      <span
                        v-if="ctx.label !== ctx.subtitle"
                        class="text-[10px] text-slate-500 font-medium truncate block leading-tight mt-0.5"
                      >
                        {{ ctx.subtitle }}
                      </span>
                    </div>
                  </div>

                  <span v-if="isWorkspaceContextActive(currentUser, ctx)" class="inline-flex items-center gap-1 text-[10px] font-extrabold text-blue-700 shrink-0">
                    <Check class="w-3 h-3 text-blue-600" />
                    <span>Active</span>
                  </span>
                  <span v-else class="text-[11px] text-slate-400 shrink-0 group-hover:text-blue-600">
                    Switch →
                  </span>
                </button>
              </div>
            </div>

            <!-- Account Actions -->
            <div class="p-2 space-y-1">
              <button
                type="button"
                @click="emit('openProfile'); isUserMenuOpen = false;"
                class="w-full text-left px-3 py-2 rounded-xl text-xs font-bold text-slate-700 hover:text-slate-950 hover:bg-slate-100 transition-colors flex items-center gap-2.5 cursor-pointer"
              >
                <Settings class="w-4 h-4 text-slate-500" />
                <span>Profile Settings</span>
              </button>

              <button
                type="button"
                @click="emit('logout'); isUserMenuOpen = false;"
                class="w-full text-left px-3 py-2 rounded-xl text-xs font-bold text-rose-600 hover:bg-rose-50 transition-colors flex items-center gap-2.5 cursor-pointer"
              >
                <LogOut class="w-4 h-4 text-rose-500" />
                <span>Log Out</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </header>
</template>
