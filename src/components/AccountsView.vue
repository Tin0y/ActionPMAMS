<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import { UserAccount, UserRole, OrgId, Activity, StudentOrganization, AdditionalOrgAffiliation, formatUserRole } from '../types';
import {
  Users,
  UserPlus,
  Search,
  Eye,
  EyeOff,
  Edit3,
  Power,
  PowerOff,
  X,
  Save,
  Building2,
  Mail,
  Lock,
  ShieldCheck,
  User,
  CheckCircle2,
  AlertTriangle,
  Calendar,
  Clock,
  ChevronDown,
  Layers,
  FileText,
  IdCard,
  Info,
  Loader2,
  Plus,
  Trash2
} from 'lucide-vue-next';
import { ORGANIZATIONS, INITIAL_USER_ACCOUNTS } from '../data/initialData';
import { isCustomAvatarUrl } from '../services/auth';
import { systemOptions, syncOptionsWithBackend, getEmailDomain } from '../services/optionsService';
import { confirmDiscardIfDirty, takeFormSnapshot } from '../services/unsavedGuard';
import OrgSelectDropdown from './OrgSelectDropdown.vue';

const institutionEmailDomain = computed(() => getEmailDomain());

const formatAccountCreatedDate = (dateStr?: string, userEmail?: string): string => {
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return dateStr.trim();
  if (dateStr) {
    try {
      const d = new Date(dateStr);
      if (!isNaN(d.getTime())) return d.toISOString().split('T')[0];
    } catch {}
  }
  if (userEmail) {
    const seed = INITIAL_USER_ACCOUNTS.find(u => u.email.toLowerCase() === userEmail.toLowerCase());
    if (seed?.createdDate) return seed.createdDate;
  }
  return '2026-01-05';
};

const props = withDefaults(
  defineProps<{
    accounts: UserAccount[];
    activities?: Activity[];
    organizations?: StudentOrganization[];
    isSaving?: boolean;
    isCreating?: boolean;
  }>(),
  {
    activities: () => [],
    organizations: () => [],
    isSaving: false,
    isCreating: false
  }
);

const emit = defineEmits<{
  (e: 'createAccount', account: Omit<UserAccount, 'id' | 'createdDate'>, plainPassword: string): void;
  (e: 'updateAccount', account: UserAccount, resetPassword?: string): void;
  (e: 'toggleAccountStatus', accountId: string): void;
  (e: 'ensureOsdAccount'): void;
  (e: 'showToast', title: string, message?: string, type?: 'success' | 'info' | 'warning'): void;
}>();

import {
  SubOrgOption,
  OrgOptionConfig,
  ORGANIZATION_OPTIONS,
  buildOrganizationOptions,
  resolveAccountSystemDetails,
  detectAccountParentOrgAndRole,
  getUserActualOrg,
  getUserParentOrg,
  isUserInSubOrg,
  getAccountDisplayRole,
  generateAutoUsernameAndEmail,
  cleanNameForIdentifier,
  getUserAssignedRoles,
  dedupeAssignedRoles,
  normalizeCanonicalRole,
  formatRoleLabel,
  SYSTEM_ASSIGNABLE_ROLES
} from '../utils/organizationUtils';

onMounted(() => {
  syncOptionsWithBackend().catch(() => {});
});

const allOrgOptions = computed(() =>
  buildOrganizationOptions(
    props.organizations && props.organizations.length > 0 ? props.organizations : ORGANIZATIONS,
    systemOptions.value
  )
);
const universityOffices = computed(() => allOrgOptions.value.filter(o => o.category === 'office'));
const studentOrganizations = computed(() => allOrgOptions.value.filter(o => o.category === 'student_org'));

const searchQuery = ref('');
const selectedRoleFilter = ref<'ALL' | 'OSD' | 'DEAN' | 'ADVISER' | 'ORG' | 'ADMIN'>('ALL');

// Modals
const isCreateModalOpen = ref(false);
const creatingAccountName = ref('');
const editingAccount = ref<UserAccount | null>(null);
const viewingAccount = ref<UserAccount | null>(null);

// Password visibility toggles (for password input fields only; stored hashes are never displayed)
const showCreatePassword = ref(false);
const showCreateConfirmPassword = ref(false);
const showEditPassword = ref(false);
const showEditConfirmPassword = ref(false);

interface AdditionalOrgFormRow {
  organization: string;
  subOrg: string;
  selectedRole: string;
  customRole: string;
}

const getOrgConfigByValue = (orgVal: string) =>
  allOrgOptions.value.find(o => o.value === orgVal);

const getSubOrgsForValue = (orgVal: string) =>
  getOrgConfigByValue(orgVal)?.subOrgs || [];

const getRolesForValue = (orgVal: string) =>
  getOrgConfigByValue(orgVal)?.roles || [];

// Form for create
const createForm = ref<{
  studentId: string;
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  organization: string;
  subOrg: string;
  selectedRole: string;
  customRole: string;
  additionalOrgs: AdditionalOrgFormRow[];
  assignedRoles: UserRole[];
  isActive: boolean;
  password: string;
  confirmPassword: string;
  agreedToTerms: boolean;
}>({
  studentId: '',
  firstName: '',
  lastName: '',
  username: '',
  email: '',
  organization: '',
  subOrg: '',
  selectedRole: '',
  customRole: '',
  additionalOrgs: [],
  assignedRoles: [],
  isActive: true,
  password: '',
  confirmPassword: '',
  agreedToTerms: false
});

const createErrors = ref<Record<string, string>>({});

// Real-time automatic username and institutional email generation
watch(
  () => [createForm.value.firstName, createForm.value.lastName],
  ([newFirst, newLast]) => {
    if ((newFirst && newFirst.trim()) || (newLast && newLast.trim())) {
      const generated = generateAutoUsernameAndEmail(
        newFirst || '',
        newLast || '',
        props.accounts
      );
      createForm.value.username = generated.username;
      createForm.value.email = generated.email;
      delete createErrors.value.email;
    } else {
      createForm.value.username = '';
      createForm.value.email = '';
    }
  }
);

const createSelectedOrgConfig = computed(() => allOrgOptions.value.find(o => o.value === createForm.value.organization));
const createIsStudentOrg = computed(() => createSelectedOrgConfig.value?.category === 'student_org');
const createAvailableSubOrgs = computed(() => createSelectedOrgConfig.value?.subOrgs || []);
const createHasSubOrgs = computed(() => createAvailableSubOrgs.value.length > 0);
const createAvailableRoles = computed(() => createSelectedOrgConfig.value?.roles || []);
const createIsRoleDisabled = computed(() => !createForm.value.organization);
const createIsOthersRole = computed(() => createForm.value.selectedRole === 'Others');

const createPrimarySystemRole = computed<UserRole | null>(() => {
  if (!createForm.value.organization || !createForm.value.selectedRole) return null;
  return resolveAccountSystemDetails(
    createForm.value.organization,
    createForm.value.selectedRole,
    createForm.value.customRole,
    allOrgOptions.value
  ).systemRole;
});

const handleCreateOrgChange = () => {
  createForm.value.subOrg = '';
  createForm.value.selectedRole = '';
  createForm.value.customRole = '';
  createForm.value.assignedRoles = [];
  if (!createIsStudentOrg.value) {
    createForm.value.additionalOrgs = [];
  }
  delete createErrors.value.organization;
  delete createErrors.value.subOrg;
  delete createErrors.value.selectedRole;
  delete createErrors.value.customRole;
};

const handleCreateRoleChange = () => {
  if (createForm.value.selectedRole !== 'Others') {
    createForm.value.customRole = '';
  }
  if (createPrimarySystemRole.value) {
    createForm.value.assignedRoles = createForm.value.assignedRoles.filter(
      r => normalizeCanonicalRole(r) !== createPrimarySystemRole.value
    );
  }
  delete createErrors.value.selectedRole;
  delete createErrors.value.customRole;
  delete createErrors.value.assignedRoles;
};

const toggleCreateAssignedRole = (role: UserRole) => {
  const canonical = normalizeCanonicalRole(role) || role;
  if (canonical === createPrimarySystemRole.value) {
    // Primary role is automatically included; cannot be toggled as an additional role
    return;
  }
  const normalized = dedupeAssignedRoles(createForm.value.assignedRoles);
  const idx = normalized.indexOf(canonical);
  if (idx === -1) {
    normalized.push(canonical);
  } else {
    normalized.splice(idx, 1);
  }
  createForm.value.assignedRoles = dedupeAssignedRoles(normalized);
  delete createErrors.value.assignedRoles;
};

const addCreateAdditionalOrg = () => {
  createForm.value.additionalOrgs.push({
    organization: '',
    subOrg: '',
    selectedRole: '',
    customRole: ''
  });
};

const removeCreateAdditionalOrg = (idx: number) => {
  createForm.value.additionalOrgs.splice(idx, 1);
  delete createErrors.value[`addOrg_${idx}_organization`];
  delete createErrors.value[`addOrg_${idx}_subOrg`];
  delete createErrors.value[`addOrg_${idx}_selectedRole`];
  delete createErrors.value[`addOrg_${idx}_customRole`];
};

const handleCreateAdditionalOrgChange = (idx: number) => {
  const row = createForm.value.additionalOrgs[idx];
  if (!row) return;
  row.subOrg = '';
  row.selectedRole = '';
  row.customRole = '';
  delete createErrors.value[`addOrg_${idx}_organization`];
  delete createErrors.value[`addOrg_${idx}_subOrg`];
  delete createErrors.value[`addOrg_${idx}_selectedRole`];
  delete createErrors.value[`addOrg_${idx}_customRole`];
};

const handleCreateAdditionalRoleChange = (idx: number) => {
  const row = createForm.value.additionalOrgs[idx];
  if (!row) return;
  if (row.selectedRole !== 'Others') {
    row.customRole = '';
  }
  delete createErrors.value[`addOrg_${idx}_selectedRole`];
  delete createErrors.value[`addOrg_${idx}_customRole`];
};

const createFormInitialSnapshot = ref('');
const editFormInitialSnapshot = ref('');

const requestCloseCreateAccountModal = () => {
  const isDirty = takeFormSnapshot(createForm.value) !== createFormInitialSnapshot.value;
  confirmDiscardIfDirty(isDirty, () => {
    isCreateModalOpen.value = false;
  });
};

const requestCloseEditAccountModal = () => {
  const isDirty = takeFormSnapshot(editForm.value) !== editFormInitialSnapshot.value;
  confirmDiscardIfDirty(isDirty, () => {
    editingAccount.value = null;
  });
};

const handleOpenCreate = () => {
  createForm.value = {
    studentId: '',
    firstName: '',
    lastName: '',
    username: '',
    email: '',
    organization: '',
    subOrg: '',
    selectedRole: '',
    customRole: '',
    additionalOrgs: [],
    assignedRoles: [],
    isActive: true,
    password: '',
    confirmPassword: '',
    agreedToTerms: false
  };
  createFormInitialSnapshot.value = takeFormSnapshot(createForm.value);
  createErrors.value = {};
  showCreatePassword.value = false;
  showCreateConfirmPassword.value = false;
  isCreateModalOpen.value = true;
};

const handleSaveCreate = () => {
  const errs: Record<string, string> = {};
  const cleanStudentId = createForm.value.studentId.trim();
  if (!cleanStudentId) {
    errs.studentId = 'ID Number is required.';
  } else if (!/^\d{5,10}$/.test(cleanStudentId)) {
    errs.studentId = 'ID Number must be between 5 and 10 digits (e.g. 102XXXX).';
  } else if (props.accounts.some(a => a.studentId && a.studentId.trim() === cleanStudentId)) {
    errs.studentId = 'This ID Number is already registered.';
  }

  if (!createForm.value.firstName.trim()) errs.firstName = 'First Name is required.';
  if (!createForm.value.lastName.trim()) errs.lastName = 'Last Name is required.';
  if (!createForm.value.email.trim()) {
    errs.email = 'Email Address is required.';
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(createForm.value.email.trim())) {
    errs.email = 'Please provide a valid email address.';
  }
  if (!createForm.value.organization) {
    errs.organization = 'Please select an Organization / Office.';
  }
  if (createHasSubOrgs.value && !createForm.value.subOrg) {
    errs.subOrg = 'Please select a Sub-Organization.';
  }
  if (!createForm.value.selectedRole) {
    errs.selectedRole = 'Please select a Role.';
  }
  if (createIsOthersRole.value && !createForm.value.customRole.trim()) {
    errs.customRole = 'Please specify the custom role.';
  }

  // Validate additional organizations
  const createPrimaryActualKey = `${createForm.value.organization}::${createHasSubOrgs.value && createForm.value.subOrg && createForm.value.subOrg !== createForm.value.organization ? createForm.value.subOrg : createForm.value.organization}`.toLowerCase();
  const seenCreateOrgKeys = new Set<string>(createForm.value.organization ? [createPrimaryActualKey] : []);
  createForm.value.additionalOrgs.forEach((row, idx) => {
    const subOrgs = getSubOrgsForValue(row.organization);
    if (!row.organization) {
      errs[`addOrg_${idx}_organization`] = 'Please select an Organization / Office.';
    } else {
      const actualKey = `${row.organization}::${subOrgs.length > 0 && row.subOrg && row.subOrg !== row.organization ? row.subOrg : row.organization}`.toLowerCase();
      if (seenCreateOrgKeys.has(actualKey)) {
        errs[`addOrg_${idx}_organization`] = 'This organization is already assigned to this account.';
      } else {
        seenCreateOrgKeys.add(actualKey);
      }
    }
    if (subOrgs.length > 0 && !row.subOrg) {
      errs[`addOrg_${idx}_subOrg`] = 'Please select a Sub-Organization.';
    }
    if (!row.selectedRole) {
      errs[`addOrg_${idx}_selectedRole`] = 'Please select a Role.';
    }
    if (row.selectedRole === 'Others' && !row.customRole.trim()) {
      errs[`addOrg_${idx}_customRole`] = 'Please specify the custom role.';
    }
  });

  if (!createForm.value.password.trim()) {
    errs.password = 'Password is required.';
  } else if (createForm.value.password.length < 8) {
    errs.password = 'Password must be at least 8 characters long.';
  }
  if (createForm.value.password !== createForm.value.confirmPassword) {
    errs.confirmPassword = 'Passwords do not match.';
  }
  if (!createForm.value.agreedToTerms) {
    errs.terms = 'You must agree to the Terms of Service.';
  }

  createErrors.value = errs;
  if (Object.keys(errs).length > 0) {
    emit('showToast', 'Validation Error', 'Please complete all required fields.', 'warning');
    return;
  }

  const details = resolveAccountSystemDetails(
    createForm.value.organization,
    createForm.value.selectedRole,
    createForm.value.customRole,
    allOrgOptions.value
  );

  const resolvedAdditionalOrgs: AdditionalOrgAffiliation[] = createForm.value.additionalOrgs.map((row) => {
    const rowDetails = resolveAccountSystemDetails(
      row.organization,
      row.selectedRole,
      row.customRole,
      allOrgOptions.value
    );
    const rowSubOrgs = getSubOrgsForValue(row.organization);
    const rawRowSub = rowSubOrgs.length > 0 ? row.subOrg : undefined;
    const isRowDirect = !rawRowSub || rawRowSub === row.organization;
    return {
      parentOrg: row.organization,
      subOrg: isRowDirect ? undefined : rawRowSub,
      actualOrg: isRowDirect ? row.organization : rawRowSub!,
      orgId: rowDetails.orgId,
      orgName: rowDetails.orgName,
      selectedRole: row.selectedRole,
      customRole: row.selectedRole === 'Others' ? row.customRole.trim() : undefined,
      displayRole: rowDetails.displayRole,
      systemRole: rowDetails.systemRole,
      collegeId: rowDetails.collegeId,
      organizationType: rowDetails.organizationType
    };
  });

  const primaryRole = details.systemRole;
  const additionalOrgRoles = resolvedAdditionalOrgs.map(a => a.systemRole);
  const additionalRoles = createForm.value.assignedRoles.filter(
    r => normalizeCanonicalRole(r) !== primaryRole
  );
  const finalRoles = dedupeAssignedRoles([
    primaryRole,
    ...additionalOrgRoles,
    ...additionalRoles
  ]);
  const selectedParentOrg = createForm.value.organization;
  const rawSubOrg = createHasSubOrgs.value ? createForm.value.subOrg : undefined;
  const isDirectParent = !rawSubOrg || rawSubOrg === selectedParentOrg;
  const actualOrg = isDirectParent ? selectedParentOrg : rawSubOrg;
  const subOrg = isDirectParent ? undefined : rawSubOrg;

  const fullName = `${createForm.value.firstName.trim()} ${createForm.value.lastName.trim()}`;
  creatingAccountName.value = fullName;
  const submittedPassword = createForm.value.password;
  emit(
    'createAccount',
    {
      studentId: cleanStudentId,
      firstName: createForm.value.firstName.trim(),
      lastName: createForm.value.lastName.trim(),
      name: fullName,
      username: createForm.value.username.trim(),
      email: createForm.value.email.trim(),
      parentOrg: selectedParentOrg,
      actualOrg,
      subOrg,
      selectedRole: createForm.value.selectedRole,
      customRole: createIsOthersRole.value ? createForm.value.customRole.trim() : undefined,
      displayRole: details.displayRole,
      role: primaryRole,
      roles: finalRoles,
      activeRole: primaryRole,
      assignedRoles: finalRoles.map(formatRoleLabel),
      orgId: details.orgId,
      orgName: details.orgName,
      collegeId: details.collegeId,
      organizationType: details.organizationType,
      additionalOrganizations: resolvedAdditionalOrgs,
      isActive: createForm.value.isActive,
      avatar: (createForm.value.firstName.trim()[0] + createForm.value.lastName.trim()[0]).toUpperCase()
    },
    submittedPassword
  );

  createForm.value.password = '';
  createForm.value.confirmPassword = '';
  isCreateModalOpen.value = false;
};

// Form for edit
const editForm = ref<{
  studentId: string;
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  organization: string;
  subOrg: string;
  selectedRole: string;
  customRole: string;
  additionalOrgs: AdditionalOrgFormRow[];
  assignedRoles: UserRole[];
  isActive: boolean;
  newPassword: string;
  confirmNewPassword: string;
}>({
  studentId: '',
  firstName: '',
  lastName: '',
  username: '',
  email: '',
  organization: '',
  subOrg: '',
  selectedRole: '',
  customRole: '',
  additionalOrgs: [],
  assignedRoles: [],
  isActive: true,
  newPassword: '',
  confirmNewPassword: ''
});
const editErrors = ref<Record<string, string>>({});

const editSelectedOrgConfig = computed(() => allOrgOptions.value.find(o => o.value === editForm.value.organization));
const editIsStudentOrg = computed(() => editSelectedOrgConfig.value?.category === 'student_org');
const editAvailableSubOrgs = computed(() => editSelectedOrgConfig.value?.subOrgs || []);
const editHasSubOrgs = computed(() => editAvailableSubOrgs.value.length > 0);
const editAvailableRoles = computed(() => editSelectedOrgConfig.value?.roles || []);
const editIsRoleDisabled = computed(() => !editForm.value.organization);
const editIsOthersRole = computed(() => editForm.value.selectedRole === 'Others');

const editPrimarySystemRole = computed<UserRole | null>(() => {
  if (!editForm.value.organization || !editForm.value.selectedRole) return null;
  return resolveAccountSystemDetails(
    editForm.value.organization,
    editForm.value.selectedRole,
    editForm.value.customRole,
    allOrgOptions.value
  ).systemRole;
});

const handleEditOrgChange = () => {
  editForm.value.subOrg = '';
  editForm.value.selectedRole = '';
  editForm.value.customRole = '';
  editForm.value.assignedRoles = [];
  if (!editIsStudentOrg.value) {
    editForm.value.additionalOrgs = [];
  }
  delete editErrors.value.organization;
  delete editErrors.value.subOrg;
  delete editErrors.value.selectedRole;
  delete editErrors.value.customRole;
};

const handleEditRoleChange = () => {
  if (editForm.value.selectedRole !== 'Others') {
    editForm.value.customRole = '';
  }
  if (editPrimarySystemRole.value) {
    editForm.value.assignedRoles = editForm.value.assignedRoles.filter(
      r => normalizeCanonicalRole(r) !== editPrimarySystemRole.value
    );
  }
  delete editErrors.value.selectedRole;
  delete editErrors.value.customRole;
  delete editErrors.value.assignedRoles;
};

const toggleEditAssignedRole = (role: UserRole) => {
  const canonical = normalizeCanonicalRole(role) || role;
  if (canonical === editPrimarySystemRole.value) {
    // Primary role is automatically included; cannot be toggled as an additional role
    return;
  }
  const normalized = dedupeAssignedRoles(editForm.value.assignedRoles);
  const idx = normalized.indexOf(canonical);
  if (idx === -1) {
    normalized.push(canonical);
  } else {
    normalized.splice(idx, 1);
  }
  editForm.value.assignedRoles = dedupeAssignedRoles(normalized);
  delete editErrors.value.assignedRoles;
};

const addEditAdditionalOrg = () => {
  editForm.value.additionalOrgs.push({
    organization: '',
    subOrg: '',
    selectedRole: '',
    customRole: ''
  });
};

const removeEditAdditionalOrg = (idx: number) => {
  editForm.value.additionalOrgs.splice(idx, 1);
  delete editErrors.value[`addOrg_${idx}_organization`];
  delete editErrors.value[`addOrg_${idx}_subOrg`];
  delete editErrors.value[`addOrg_${idx}_selectedRole`];
  delete editErrors.value[`addOrg_${idx}_customRole`];
};

const handleEditAdditionalOrgChange = (idx: number) => {
  const row = editForm.value.additionalOrgs[idx];
  if (!row) return;
  row.subOrg = '';
  row.selectedRole = '';
  row.customRole = '';
  delete editErrors.value[`addOrg_${idx}_organization`];
  delete editErrors.value[`addOrg_${idx}_subOrg`];
  delete editErrors.value[`addOrg_${idx}_selectedRole`];
  delete editErrors.value[`addOrg_${idx}_customRole`];
};

const handleEditAdditionalRoleChange = (idx: number) => {
  const row = editForm.value.additionalOrgs[idx];
  if (!row) return;
  if (row.selectedRole !== 'Others') {
    row.customRole = '';
  }
  delete editErrors.value[`addOrg_${idx}_selectedRole`];
  delete editErrors.value[`addOrg_${idx}_customRole`];
};

let isHydratingEditForm = false;
const isEditUsernameManuallyEdited = ref(false);
const isEditEmailManuallyEdited = ref(false);

const handleOpenEdit = (acc: UserAccount) => {
  isHydratingEditForm = true;
  editingAccount.value = JSON.parse(JSON.stringify(acc));
  const detected = detectAccountParentOrgAndRole(acc, allOrgOptions.value);
  const detectedPrimary = detected.parentOrg && detected.selectedRole
    ? resolveAccountSystemDetails(
        detected.parentOrg,
        detected.selectedRole,
        detected.customRole,
        allOrgOptions.value
      ).systemRole
    : (normalizeCanonicalRole(acc.role) || 'ROLE_ORGANIZATION');

  const existingRoles = getUserAssignedRoles(acc);
  // Additional roles are any roles OTHER than the primary role
  const additionalRoles = existingRoles.filter(
    r => normalizeCanonicalRole(r) !== detectedPrimary
  );

  const hydratedAdditionalOrgs: AdditionalOrgFormRow[] = Array.isArray(acc.additionalOrganizations)
    ? acc.additionalOrganizations.map((a) => ({
        organization: a.parentOrg || a.orgId || '',
        subOrg: a.subOrg || (getSubOrgsForValue(a.parentOrg || a.orgId || '').length > 0 ? (a.actualOrg || a.parentOrg || '') : ''),
        selectedRole: a.selectedRole || a.displayRole || '',
        customRole: a.customRole || ''
      }))
    : [];

  editForm.value = {
    studentId: acc.studentId || '',
    firstName: acc.firstName || (acc.name ? acc.name.split(' ')[0] : ''),
    lastName: acc.lastName || (acc.name ? acc.name.split(' ').slice(1).join(' ') : ''),
    username: acc.username || (acc.email ? acc.email.split('@')[0] : ''),
    email: acc.email,
    organization: detected.parentOrg,
    subOrg: detected.subOrg,
    selectedRole: detected.selectedRole,
    customRole: detected.customRole,
    additionalOrgs: hydratedAdditionalOrgs,
    assignedRoles: additionalRoles,
    isActive: acc.isActive,
    newPassword: '',
    confirmNewPassword: ''
  };
  showEditPassword.value = false;
  showEditConfirmPassword.value = false;
  isEditUsernameManuallyEdited.value = false;
  isEditEmailManuallyEdited.value = false;
  editErrors.value = {};
  editFormInitialSnapshot.value = takeFormSnapshot(editForm.value);
  isHydratingEditForm = false;
};

const handleRegenerateEditCredentials = () => {
  if (!editForm.value.firstName.trim() && !editForm.value.lastName.trim()) return;
  isEditUsernameManuallyEdited.value = false;
  isEditEmailManuallyEdited.value = false;
  const gen = generateAutoUsernameAndEmail(
    editForm.value.firstName,
    editForm.value.lastName,
    props.accounts,
    editingAccount.value?.id
  );
  if (gen.username) editForm.value.username = gen.username;
  if (gen.email) {
    editForm.value.email = gen.email;
    delete editErrors.value.email;
  }
};

// Real-time automatic username & institutional email updates when editing First Name or Last Name
watch(
  () => [editForm.value.firstName, editForm.value.lastName],
  ([newFirst, newLast]) => {
    if (!editingAccount.value || isHydratingEditForm) return;
    if ((newFirst && newFirst.trim()) || (newLast && newLast.trim())) {
      const gen = generateAutoUsernameAndEmail(
        newFirst || '',
        newLast || '',
        props.accounts,
        editingAccount.value.id
      );
      if (!isEditUsernameManuallyEdited.value) {
        editForm.value.username = gen.username;
      }
      if (!isEditEmailManuallyEdited.value) {
        editForm.value.email = gen.email;
        delete editErrors.value.email;
      }
    } else {
      if (!isEditUsernameManuallyEdited.value) editForm.value.username = '';
      if (!isEditEmailManuallyEdited.value) editForm.value.email = '';
    }
  },
  { flush: 'sync' }
);

const handleSaveEdit = () => {
  if (!editingAccount.value) return;

  const errs: Record<string, string> = {};
  const cleanEditStudentId = editForm.value.studentId.trim();
  if (!cleanEditStudentId) {
    errs.studentId = 'ID Number is required.';
  } else if (!/^\d{5,10}$/.test(cleanEditStudentId)) {
    errs.studentId = 'ID Number must be between 5 and 10 digits (e.g. 102XXXX).';
  } else if (props.accounts.some(a => a.id !== editingAccount.value?.id && a.studentId && a.studentId.trim() === cleanEditStudentId)) {
    errs.studentId = 'This ID Number is already registered to another account.';
  }

  if (!editForm.value.firstName.trim()) errs.firstName = 'First Name is required.';
  if (!editForm.value.lastName.trim()) errs.lastName = 'Last Name is required.';
  if (!editForm.value.email.trim()) {
    errs.email = 'Email Address is required.';
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(editForm.value.email.trim())) {
    errs.email = 'Please provide a valid email address.';
  }
  if (!editForm.value.organization) {
    errs.organization = 'Please select an Organization / Office.';
  }
  if (editHasSubOrgs.value && !editForm.value.subOrg) {
    errs.subOrg = 'Please select a Sub-Organization.';
  }
  if (!editForm.value.selectedRole) {
    errs.selectedRole = 'Please select a Role.';
  }
  if (editIsOthersRole.value && !editForm.value.customRole.trim()) {
    errs.customRole = 'Please specify the custom role.';
  }

  // Validate additional organizations
  const editPrimaryActualKey = `${editForm.value.organization}::${editHasSubOrgs.value && editForm.value.subOrg && editForm.value.subOrg !== editForm.value.organization ? editForm.value.subOrg : editForm.value.organization}`.toLowerCase();
  const seenEditOrgKeys = new Set<string>(editForm.value.organization ? [editPrimaryActualKey] : []);
  editForm.value.additionalOrgs.forEach((row, idx) => {
    const subOrgs = getSubOrgsForValue(row.organization);
    if (!row.organization) {
      errs[`addOrg_${idx}_organization`] = 'Please select an Organization / Office.';
    } else {
      const actualKey = `${row.organization}::${subOrgs.length > 0 && row.subOrg && row.subOrg !== row.organization ? row.subOrg : row.organization}`.toLowerCase();
      if (seenEditOrgKeys.has(actualKey)) {
        errs[`addOrg_${idx}_organization`] = 'This organization is already assigned to this account.';
      } else {
        seenEditOrgKeys.add(actualKey);
      }
    }
    if (subOrgs.length > 0 && !row.subOrg) {
      errs[`addOrg_${idx}_subOrg`] = 'Please select a Sub-Organization.';
    }
    if (!row.selectedRole) {
      errs[`addOrg_${idx}_selectedRole`] = 'Please select a Role.';
    }
    if (row.selectedRole === 'Others' && !row.customRole.trim()) {
      errs[`addOrg_${idx}_customRole`] = 'Please specify the custom role.';
    }
  });

  if (editForm.value.newPassword || editForm.value.confirmNewPassword) {
    if (editForm.value.newPassword.length < 8) {
      errs.newPassword = 'Reset password must be at least 8 characters long.';
    } else if (!editForm.value.newPassword.trim()) {
      errs.newPassword = 'Reset password cannot consist solely of whitespace.';
    }
    if (editForm.value.newPassword !== editForm.value.confirmNewPassword) {
      errs.confirmNewPassword = 'Reset passwords do not match.';
    }
  }

  editErrors.value = errs;
  if (Object.keys(errs).length > 0) {
    emit('showToast', 'Validation Error', 'Please complete all required fields.', 'warning');
    return;
  }

  const details = resolveAccountSystemDetails(
    editForm.value.organization,
    editForm.value.selectedRole,
    editForm.value.customRole,
    allOrgOptions.value
  );

  const resolvedAdditionalOrgs: AdditionalOrgAffiliation[] = editForm.value.additionalOrgs.map((row) => {
    const rowDetails = resolveAccountSystemDetails(
      row.organization,
      row.selectedRole,
      row.customRole,
      allOrgOptions.value
    );
    const rowSubOrgs = getSubOrgsForValue(row.organization);
    const rawRowSub = rowSubOrgs.length > 0 ? row.subOrg : undefined;
    const isRowDirect = !rawRowSub || rawRowSub === row.organization;
    return {
      parentOrg: row.organization,
      subOrg: isRowDirect ? undefined : rawRowSub,
      actualOrg: isRowDirect ? row.organization : rawRowSub!,
      orgId: rowDetails.orgId,
      orgName: rowDetails.orgName,
      selectedRole: row.selectedRole,
      customRole: row.selectedRole === 'Others' ? row.customRole.trim() : undefined,
      displayRole: rowDetails.displayRole,
      systemRole: rowDetails.systemRole,
      collegeId: rowDetails.collegeId,
      organizationType: rowDetails.organizationType
    };
  });

  const primaryRole = details.systemRole;
  const additionalOrgRoles = resolvedAdditionalOrgs.map(a => a.systemRole);
  const additionalRoles = editForm.value.assignedRoles.filter(
    r => normalizeCanonicalRole(r) !== primaryRole
  );
  const finalRoles = dedupeAssignedRoles([
    primaryRole,
    ...additionalOrgRoles,
    ...additionalRoles
  ]);

  const selectedParentOrg = editForm.value.organization;
  const rawSubOrg = editHasSubOrgs.value ? editForm.value.subOrg : undefined;
  const isDirectParent = !rawSubOrg || rawSubOrg === selectedParentOrg;
  const actualOrg = isDirectParent ? selectedParentOrg : rawSubOrg;
  const subOrg = isDirectParent ? undefined : rawSubOrg;

  const fullName = `${editForm.value.firstName.trim()} ${editForm.value.lastName.trim()}`;
  const rawUsername = editForm.value.username?.trim() || editingAccount.value.username || editingAccount.value.email.split('@')[0];
  const sanitizedUsername = rawUsername
    .replace(/[ñÑ]/g, 'n')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const sanitizedEmail = editForm.value.email.trim()
    .replace(/[ñÑ]/g, 'n')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const updated: UserAccount = {
    ...editingAccount.value,
    studentId: cleanEditStudentId,
    firstName: editForm.value.firstName.trim(),
    lastName: editForm.value.lastName.trim(),
    name: fullName,
    username: sanitizedUsername,
    email: sanitizedEmail,
    parentOrg: selectedParentOrg,
    actualOrg,
    subOrg,
    selectedRole: editForm.value.selectedRole,
    customRole: editIsOthersRole.value ? editForm.value.customRole.trim() : undefined,
    displayRole: details.displayRole,
    role: primaryRole,
    roles: finalRoles,
    activeRole: primaryRole,
    assignedRoles: finalRoles.map(formatRoleLabel),
    orgId: details.orgId,
    orgName: details.orgName,
    collegeId: details.collegeId,
    organizationType: details.organizationType,
    additionalOrganizations: resolvedAdditionalOrgs,
    isActive: editForm.value.isActive,
    avatar: isCustomAvatarUrl(editingAccount.value.avatar)
      ? editingAccount.value.avatar
      : (editingAccount.value.avatar || '')
  };

  const resetPassword = editForm.value.newPassword ? editForm.value.newPassword : undefined;
  emit('updateAccount', updated, resetPassword);
  editForm.value.newPassword = '';
  editForm.value.confirmNewPassword = '';
  editingAccount.value = null;
};

const getDisplayName = (account: UserAccount) => {
  if (account.firstName || account.lastName) {
    return `${account.firstName || ''} ${account.lastName || ''}`.trim();
  }
  return account.name || '';
};

const matchesAccountSearch = (acc: UserAccount, rawQuery: string): boolean => {
  const q = rawQuery.toLowerCase().trim();
  if (!q) return true;

  const fullName = getDisplayName(acc);
  const actualOrg = getUserActualOrg(acc);
  const parentOrg = getUserParentOrg(acc);
  const computedDisplayRole = getAccountDisplayRole(acc);
  const canonicalRoleLabel = formatRoleLabel(acc.role);
  const multiRoleLabels = getUserAssignedRoles(acc).flatMap(r => [r, formatRoleLabel(r)]);
  const customAssignedRoles = Array.isArray(acc.assignedRoles) ? acc.assignedRoles : [];
  const orgConfig = allOrgOptions.value.find(
    o => o.value === parentOrg || o.orgId === acc.orgId || o.value === actualOrg
  );

  const searchableFields: Array<string | undefined | null> = [
    fullName,
    acc.studentId,
    acc.username,
    acc.username ? `@${acc.username}` : undefined,
    acc.email,
    acc.orgId,
    acc.orgName,
    orgConfig?.label,
    actualOrg,
    parentOrg,
    acc.subOrg,
    acc.role,
    acc.displayRole,
    acc.selectedRole,
    acc.customRole,
    computedDisplayRole,
    canonicalRoleLabel,
    ...multiRoleLabels,
    ...customAssignedRoles,
    ...(Array.isArray(acc.additionalOrganizations)
      ? acc.additionalOrganizations.flatMap(a => [a.orgId, a.orgName, a.parentOrg, a.actualOrg, a.subOrg, a.displayRole, a.selectedRole])
      : [])
  ];

  const haystacks = searchableFields
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map(v => v.toLowerCase());

  if (haystacks.some(h => h.includes(q))) {
    return true;
  }

  // Support multi-word searches across fields (e.g. "SSC President" or "CBIT Adviser")
  const terms = q.split(/\s+/).filter(Boolean);
  if (terms.length > 1) {
    const combined = haystacks.join(' ');
    return terms.every(t => combined.includes(t));
  }

  return false;
};

const filteredAccounts = computed(() => {
  return props.accounts
    .filter((acc) => {
      if (!matchesAccountSearch(acc, searchQuery.value)) return false;
      const parentOrg = getUserParentOrg(acc);

      if (selectedRoleFilter.value === 'OSD') {
        return acc.role === 'ROLE_OSD' || acc.role === 'OSD Officer' || acc.role === 'OSD Director' || acc.orgId === 'OSD' || parentOrg === 'OSD';
      }
      if (selectedRoleFilter.value === 'DEAN') {
        return acc.role === 'ROLE_DEAN' || acc.role === 'Dean / College Reviewer' || parentOrg === 'College Dean';
      }
      if (selectedRoleFilter.value === 'ADVISER') {
        return acc.role === 'ROLE_ADVISER' || acc.role === 'Faculty Adviser' || acc.selectedRole === 'Adviser' || (acc.displayRole && acc.displayRole.includes('Adviser'));
      }
      if (selectedRoleFilter.value === 'ORG') {
        const isAdv = acc.role === 'ROLE_ADVISER' || acc.role === 'Faculty Adviser' || acc.selectedRole === 'Adviser' || (acc.displayRole && acc.displayRole.includes('Adviser'));
        if (isAdv) return false;
        return acc.role === 'ROLE_ORGANIZATION' || acc.role === 'Org President' || acc.role === 'Org Treasurer' ||
          ['SSC', 'CBIT SEC', 'ELSSA', 'CESS SO', 'FIMSSO', 'KAABAG', 'SenSSo'].includes(parentOrg) ||
          ['SSC', 'CBIT SEC', 'ELSSA', 'CESS SO', 'FIMSSO', 'KAABAG', 'SenSSo'].includes(acc.orgId || '');
      }
      if (selectedRoleFilter.value === 'ADMIN') {
        return acc.role === 'ROLE_ADMIN' || acc.role === 'System Administrator';
      }

      return true;
    })
    .sort((a, b) => {
      const nameCompare = getDisplayName(a).localeCompare(getDisplayName(b), undefined, {
        sensitivity: 'base',
        numeric: true
      });
      if (nameCompare !== 0) return nameCompare;
      return (a.email || '').localeCompare(b.email || '', undefined, { sensitivity: 'base' });
    });
});

const getInitials = (account: UserAccount) => {
  if (account.firstName && account.lastName) {
    return (account.firstName[0] + account.lastName[0]).toUpperCase();
  }
  const name = account.name || '';
  return name.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();
};

const getOrgNameById = (id?: string) => {
  if (!id) return 'Unassigned';
  const found = ORGANIZATION_OPTIONS.find(o => o.value === id || o.orgId === id);
  if (found) return found.orgName;
  if (id === 'OSD') return 'Office of Student Development (OSD)';
  if (id === 'OVCSAS') return 'Office of the Vice Chancellor for Student Affairs and Services';
  if (id === 'OC') return 'Office of the Chancellor';
  if (id === 'ADMIN') return 'Not Affiliated';
  if (id === 'COLLEGE') return 'College / Academic Reviewer';
  const org = ORGANIZATIONS.find((o) => o.id === id);
  return org ? org.name : id;
};

// Deactivation confirmation modal state
const deactivatingAccount = ref<UserAccount | null>(null);
const accountPendingActivities = ref<Activity[]>([]);

const getActivePendingActivitiesForAccount = (acc: UserAccount): Activity[] => {
  if (!props.activities || props.activities.length === 0) return [];
  const userFullName = (acc.name || `${acc.firstName || ''} ${acc.lastName || ''}`).trim().toLowerCase();
  const userOrg = acc.orgId;

  return props.activities.filter((act) => {
    // Is activity associated with this user's organization or user specifically?
    const isUserOrg = userOrg && !['ADMIN', 'OSD', 'OVCSAS', 'OC', 'COLLEGE'].includes(userOrg) && act.orgId === userOrg;
    const isAuthor = 
      (act.proposedBy && act.proposedBy.toLowerCase().includes(userFullName)) ||
      (act.personAssigned && act.personAssigned.toLowerCase().includes(userFullName));

    if (!isUserOrg && !isAuthor) return false;

    // Active pending if not completed
    const isCompleted = act.status === 'COMPLETED' || act.accomplishmentForm?.isCompleted === true;
    return !isCompleted;
  });
};

const handleToggle = (acc: UserAccount) => {
  if (acc.isActive) {
    // Prompt first before deactivating!
    deactivatingAccount.value = acc;
    accountPendingActivities.value = getActivePendingActivitiesForAccount(acc);
  } else {
    // Reactivating account (App.vue handles the notification)
    emit('toggleAccountStatus', acc.id);
  }
};

const confirmDeactivateAccount = () => {
  if (deactivatingAccount.value) {
    const acc = deactivatingAccount.value;
    emit('toggleAccountStatus', acc.id);
    if (viewingAccount.value && viewingAccount.value.id === acc.id) {
      viewingAccount.value.isActive = false;
    }
    deactivatingAccount.value = null;
    accountPendingActivities.value = [];
  }
};

const cancelDeactivateAccount = () => {
  deactivatingAccount.value = null;
  accountPendingActivities.value = [];
};
</script>


<template>
  <div class="space-y-6">
    <!-- Header Banner -->
    <div class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-6">
      <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div class="flex items-center gap-2 mb-1">
            <span class="page-kicker">
              Identity &amp; Access Management
            </span>
          </div>
          <h2 class="page-title flex items-center gap-2">
            <span>User Accounts</span>
            <span
              class="info-cue"
              title="Manage user accounts, roles, and permissions across the system."
            >
              <Info class="w-3.5 h-3.5" />
            </span>
          </h2>
        </div>
        <div class="flex items-center gap-3">
          <span
            v-if="props.isSaving"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 text-xs font-semibold"
          >
            <Loader2 class="w-3.5 h-3.5 animate-spin" />
            <span>Saving to database...</span>
          </span>
          <button
            id="btn-create-account"
            @click="handleOpenCreate"
            class="btn-primary"
          >
            <UserPlus class="w-4 h-4" />
            <span>Create Account</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Search -->
    <div class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-4">
      <div class="relative w-full">
        <Search class="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          v-model="searchQuery"
          type="text"
          placeholder="Search by ID number, user name, institutional email, organization, or role..."
          class="w-full pl-10 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white"
        />
      </div>
    </div>

    <!-- User Account Cards -->
    <div class="space-y-3">
      <div
        v-if="filteredAccounts.length === 0"
        class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-12 text-center"
      >
        <Users class="w-10 h-10 text-slate-300 mx-auto mb-2" />
        <h3 class="text-sm font-bold text-slate-800">No User Accounts Found</h3>
        <p class="text-xs text-slate-500 mt-1">Try adjusting your search terms.</p>
      </div>

      <div
        v-for="user in filteredAccounts"
        :key="user.id"
        class="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-4 hover:border-slate-300 transition-all flex flex-col md:flex-row md:items-center justify-between gap-4"
      >
        <div class="flex items-start sm:items-center gap-3.5 min-w-0 flex-1">
          <div class="relative shrink-0">
            <div
              class="w-12 h-12 rounded-2xl font-black text-sm flex items-center justify-center text-white shadow-xs overflow-hidden"
              :class="isCustomAvatarUrl(user.avatar) ? 'bg-slate-100 border border-slate-200' : (user.isActive ? 'bg-blue-600' : 'bg-slate-400')"
            >
              <img
                v-if="isCustomAvatarUrl(user.avatar)"
                :src="user.avatar"
                :alt="getDisplayName(user)"
                class="w-full h-full object-cover"
              />
              <span v-else>{{ getInitials(user) }}</span>
            </div>
            <span
              class="w-3.5 h-3.5 rounded-full border-2 border-white absolute -bottom-0.5 -right-0.5"
              :class="user.isActive ? 'bg-emerald-500' : 'bg-slate-400'"
            ></span>
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="text-sm font-bold text-slate-900 truncate">{{ getDisplayName(user) }}</h3>
              <span
                class="text-[10px] font-bold px-2 py-0.5 rounded-full border"
                :class="user.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'"
              >{{ user.isActive ? 'Active' : 'Deactivated' }}</span>
              
              <!-- Display all assigned roles -->
              <template v-if="getUserAssignedRoles(user).length > 1">
                <span
                  v-for="r in getUserAssignedRoles(user)"
                  :key="r"
                  class="text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-md flex items-center gap-1"
                  :title="'Assigned Role: ' + formatRoleLabel(r)"
                >
                  <ShieldCheck class="w-3 h-3 text-blue-600 shrink-0" />
                  <span>{{ formatRoleLabel(r) }}</span>
                  <span v-if="r === user.role" class="text-[9px] bg-blue-600 text-white px-1 py-0.2 rounded font-bold">Active</span>
                </span>
              </template>
              <span v-else class="text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-md">
                {{ getAccountDisplayRole(user) }}
              </span>
            </div>
            <p class="text-xs text-slate-500 flex items-center gap-2 mt-1 flex-wrap">
              <span v-if="user.studentId" class="inline-flex items-center gap-1 font-mono font-bold text-[11px] text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.5 rounded">
                <IdCard class="w-3 h-3 text-blue-600 shrink-0" />
                ID: {{ user.studentId }}
              </span>
              <span class="flex items-center gap-1">
                <Mail class="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <span class="truncate">{{ user.email }}</span>
              </span>
              <span v-if="user.username" class="text-[11px] text-slate-400 flex items-center gap-0.5">
                • <span class="font-mono text-slate-600">@{{ user.username }}</span>
              </span>
            </p>
            <p class="text-[11px] text-slate-600 flex items-center gap-1.5 mt-0.5 flex-wrap">
              <Building2 class="w-3.5 h-3.5 text-blue-600 shrink-0" />
              <span class="text-slate-500 font-normal">Organization:</span>
              <span class="font-semibold text-slate-800">{{ getUserActualOrg(user) }}</span>
              <span v-if="isUserInSubOrg(user)" class="text-[10px] font-medium text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-md">
                Under: <strong class="text-slate-800">{{ getUserParentOrg(user) }}</strong>
              </span>
              <span
                v-for="(addOrg, addIdx) in (user.additionalOrganizations || [])"
                :key="`${user.id}-add-${addIdx}`"
                class="text-[10px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md"
                :title="`Additional Organization: ${addOrg.actualOrg} — ${addOrg.displayRole}`"
              >
                + {{ addOrg.actualOrg }} ({{ addOrg.displayRole }})
              </span>
              <span class="text-slate-400">• Created: {{ formatAccountCreatedDate(user.createdDate, user.email) }}</span>
            </p>
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0 pt-3 md:pt-0 border-t md:border-t-0 border-slate-100 justify-end">
          <button
            @click="viewingAccount = user"
            class="btn-info btn-sm cursor-pointer"
            title="View User Profile"
          >
            <Eye class="w-3.5 h-3.5" />
            <span>View</span>
          </button>
          <button
            @click="handleOpenEdit(user)"
            class="btn-warning btn-sm cursor-pointer"
            title="Edit User Account"
          >
            <Edit3 class="w-3.5 h-3.5" />
            <span>Edit</span>
          </button>
          <button
            @click="handleToggle(user)"
            class="btn-sm cursor-pointer"
            :class="user.isActive ? 'btn-danger' : 'btn-success'"
            :title="user.isActive ? 'Deactivate this user' : 'Activate this user'"
          >
            <PowerOff v-if="user.isActive" class="w-3.5 h-3.5" />
            <Power v-else class="w-3.5 h-3.5" />
            <span>{{ user.isActive ? 'Deactivate' : 'Activate' }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- ===================== CREATE ACCOUNT MODAL ===================== -->
    <div
      v-if="isCreateModalOpen"
      class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 overflow-y-auto"
      @click.self="requestCloseCreateAccountModal"
    >
      <div class="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh] my-4 animate-in fade-in zoom-in-95 duration-150">
        <!-- Modal Header -->
        <div class="p-5 border-b border-slate-800 flex items-center justify-between bg-slate-900 text-white shrink-0">
          <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold shadow-xs">
              <UserPlus class="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 class="text-sm font-bold text-white leading-tight">Create Account</h3>
              <p class="text-xs text-slate-400">Fill in the details to provision a new user</p>
            </div>
          </div>
          <button @click="isCreateModalOpen = false" class="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"><X class="w-5 h-5" /></button>
        </div>

        <!-- Modal Body -->
        <div class="p-6 space-y-4 overflow-y-auto flex-1">
          <!-- ID Number (Unique Sign-In Identifier) -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">
              ID Number <span class="text-rose-500">*</span>
            </label>
            <div class="relative">
              <IdCard class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="create-student-id"
                v-model="createForm.studentId"
                type="text"
                maxlength="10"
                placeholder="e.g. 102XXXX"
                class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white font-mono font-medium transition-colors"
                :class="createErrors.studentId ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                @input="delete createErrors.studentId"
              />
            </div>
            <p v-if="createErrors.studentId" class="text-[10px] text-rose-500 mt-1">{{ createErrors.studentId }}</p>
            <p v-else class="text-[10px] text-slate-400 mt-1">Unique ID number used to sign in to the system (e.g. 102XXXX).</p>
          </div>

          <!-- First Name + Last Name -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">First Name <span class="text-rose-500">*</span></label>
              <div class="relative">
                <User class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="create-first-name"
                  v-model="createForm.firstName"
                  type="text"
                  placeholder="e.g. Maria"
                  class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white transition-colors"
                  :class="createErrors.firstName ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                />
              </div>
              <p v-if="createErrors.firstName" class="text-[10px] text-rose-500 mt-1">{{ createErrors.firstName }}</p>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">Last Name <span class="text-rose-500">*</span></label>
              <div class="relative">
                <User class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="create-last-name"
                  v-model="createForm.lastName"
                  type="text"
                  placeholder="e.g. Santos"
                  class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white transition-colors"
                  :class="createErrors.lastName ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                />
              </div>
              <p v-if="createErrors.lastName" class="text-[10px] text-rose-500 mt-1">{{ createErrors.lastName }}</p>
            </div>
          </div>

          <!-- Auto-Generated Username & Institutional Email Address -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <!-- Auto-generated Username -->
            <div>
              <div class="flex items-center justify-between mb-1.5">
                <label class="block text-xs font-semibold text-slate-700">Username</label>
                <span class="text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.2 rounded">Auto-generated</span>
              </div>
              <div class="relative">
                <span class="text-xs font-bold text-slate-400 absolute left-3 top-1/2 -translate-y-1/2">@</span>
                <input
                  id="create-username"
                  :value="createForm.username || 'firstname.lastname'"
                  readonly
                  type="text"
                  placeholder="e.g. alchristian.molina"
                  class="w-full pl-8 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-100/80 text-slate-700 font-mono select-all cursor-default"
                  title="Automatically generated from First Name and Last Name"
                />
              </div>
            </div>

            <!-- Auto-generated Institutional Email Address -->
            <div>
              <div class="flex items-center justify-between mb-1.5">
                <label class="block text-xs font-semibold text-slate-700">Institutional Email <span class="text-rose-500">*</span></label>
                <span class="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.2 rounded">@{{ institutionEmailDomain }}</span>
              </div>
              <div class="relative">
                <Mail class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="create-email"
                  :value="createForm.email || `firstname.lastname@${institutionEmailDomain}`"
                  readonly
                  type="email"
                  placeholder="e.g. alchristian.molina@msunaawan.edu.ph"
                  class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl bg-slate-100/80 text-slate-700 font-mono select-all cursor-default"
                  :class="createErrors.email ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                  title="Institutional email address automatically generated"
                />
              </div>
              <p v-if="createErrors.email" class="text-[10px] text-rose-500 mt-1">{{ createErrors.email }}</p>
            </div>
          </div>

          <!-- Organization / Office and Sub-Organization -->
          <div :class="createHasSubOrgs ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : 'space-y-3'">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">
                Organization / Office <span class="text-rose-500">*</span>
              </label>
              <OrgSelectDropdown
                id="create-org"
                v-model="createForm.organization"
                :offices="universityOffices"
                :student-orgs="studentOrganizations"
                :has-error="Boolean(createErrors.organization)"
                @change="handleCreateOrgChange"
              />
              <p v-if="createErrors.organization" class="text-[10px] text-rose-500 mt-1">{{ createErrors.organization }}</p>
            </div>

            <!-- Sub-Organization (conditionally rendered immediately after Organization / Office) -->
            <div v-if="createHasSubOrgs">
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">
                Sub-Organization <span class="text-rose-500">*</span>
              </label>
              <div class="relative">
                <Layers class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  id="create-sub-org"
                  v-model="createForm.subOrg"
                  @change="delete createErrors.subOrg"
                  class="w-full pl-9 pr-8 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white appearance-none transition-colors"
                  :class="createErrors.subOrg ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                >
                  <option value="" disabled>Select Sub-Organization</option>
                  <option
                    v-for="sub in createAvailableSubOrgs"
                    :key="sub.value"
                    :value="sub.value"
                  >
                    {{ sub.label }}
                  </option>
                </select>
                <ChevronDown class="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <p v-if="createErrors.subOrg" class="text-[10px] text-rose-500 mt-1">{{ createErrors.subOrg }}</p>
            </div>
          </div>

          <!-- Role and Specify Role (when Others is selected) -->
          <div :class="createIsOthersRole ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : 'space-y-3'">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">
                Role <span class="text-rose-500">*</span>
              </label>
              <div class="relative">
                <ShieldCheck class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  id="create-role"
                  v-model="createForm.selectedRole"
                  :disabled="createIsRoleDisabled"
                  @change="handleCreateRoleChange"
                  class="w-full pl-9 pr-8 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white appearance-none transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  :class="createErrors.selectedRole ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                >
                  <option value="" disabled>
                    {{ createIsRoleDisabled ? 'Select Organization / Office first' : 'Select Role' }}
                  </option>
                  <option
                    v-for="roleOpt in createAvailableRoles"
                    :key="roleOpt"
                    :value="roleOpt"
                  >
                    {{ roleOpt }}
                  </option>
                </select>
                <ChevronDown class="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <p v-if="createErrors.selectedRole" class="text-[10px] text-rose-500 mt-1">{{ createErrors.selectedRole }}</p>
            </div>

            <!-- Specify Role (conditionally rendered when Others is selected) -->
            <div v-if="createIsOthersRole">
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">
                Specify Role <span class="text-rose-500">*</span>
              </label>
              <div class="relative">
                <FileText class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="create-specify-role"
                  v-model="createForm.customRole"
                  type="text"
                  placeholder="e.g. Committee Secretary for PPI"
                  @input="delete createErrors.customRole"
                  class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white transition-colors"
                  :class="createErrors.customRole ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                />
              </div>
              <p v-if="createErrors.customRole" class="text-[10px] text-rose-500 mt-1">{{ createErrors.customRole }}</p>
            </div>
          </div>

          <!-- Additional Organizations (Only shown when a Student Organization is selected) -->
          <div v-if="createIsStudentOrg" class="space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <div class="min-w-0">
                <label class="block text-xs font-semibold text-slate-700">
                  Other Organizations <span class="text-[10px] font-normal text-slate-500">(Optional)</span>
                </label>
                <p class="text-[10px] text-slate-500">
                  Assign additional student organizations if this person belongs to more than one organization.
                </p>
              </div>
              <button
                type="button"
                @click="addCreateAdditionalOrg"
                class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-colors cursor-pointer shrink-0"
              >
                <Plus class="w-3.5 h-3.5" />
                <span>Add Another Organization</span>
              </button>
            </div>

            <div
              v-for="(addRow, idx) in createForm.additionalOrgs"
              :key="`create-add-org-${idx}`"
              class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5"
            >
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
                  <Building2 class="w-3.5 h-3.5 text-blue-600" />
                  <span>Additional Organization #{{ idx + 1 }}</span>
                </span>
                <button
                  type="button"
                  @click="removeCreateAdditionalOrg(idx)"
                  class="inline-flex items-center gap-1 text-[10px] font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 px-2 py-0.5 rounded-lg transition-colors cursor-pointer"
                  title="Remove organization"
                >
                  <Trash2 class="w-3 h-3" />
                  <span>Remove</span>
                </button>
              </div>

              <div :class="getSubOrgsForValue(addRow.organization).length > 0 ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : 'space-y-2.5'">
                <div>
                  <label class="block text-[11px] font-semibold text-slate-700 mb-1">
                    Student Organization <span class="text-rose-500">*</span>
                  </label>
                  <OrgSelectDropdown
                    :id="`create-add-org-${idx}`"
                    v-model="addRow.organization"
                    :offices="[]"
                    :student-orgs="studentOrganizations"
                    :has-error="Boolean(createErrors[`addOrg_${idx}_organization`])"
                    @change="handleCreateAdditionalOrgChange(idx)"
                  />
                  <p v-if="createErrors[`addOrg_${idx}_organization`]" class="text-[10px] text-rose-500 mt-1">
                    {{ createErrors[`addOrg_${idx}_organization`] }}
                  </p>
                </div>

                <div v-if="getSubOrgsForValue(addRow.organization).length > 0">
                  <label class="block text-[11px] font-semibold text-slate-700 mb-1">
                    Sub-Organization <span class="text-rose-500">*</span>
                  </label>
                  <div class="relative">
                    <Layers class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      v-model="addRow.subOrg"
                      @change="delete createErrors[`addOrg_${idx}_subOrg`]"
                      class="w-full pl-9 pr-8 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white appearance-none transition-colors"
                      :class="createErrors[`addOrg_${idx}_subOrg`] ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                    >
                      <option value="" disabled>Select Sub-Organization</option>
                      <option
                        v-for="sub in getSubOrgsForValue(addRow.organization)"
                        :key="sub.value"
                        :value="sub.value"
                      >
                        {{ sub.label }}
                      </option>
                    </select>
                    <ChevronDown class="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  <p v-if="createErrors[`addOrg_${idx}_subOrg`]" class="text-[10px] text-rose-500 mt-1">
                    {{ createErrors[`addOrg_${idx}_subOrg`] }}
                  </p>
                </div>
              </div>

              <div :class="addRow.selectedRole === 'Others' ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : 'space-y-2.5'">
                <div>
                  <label class="block text-[11px] font-semibold text-slate-700 mb-1">
                    Role <span class="text-rose-500">*</span>
                  </label>
                  <div class="relative">
                    <ShieldCheck class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      v-model="addRow.selectedRole"
                      :disabled="!addRow.organization"
                      @change="handleCreateAdditionalRoleChange(idx)"
                      class="w-full pl-9 pr-8 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white appearance-none transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      :class="createErrors[`addOrg_${idx}_selectedRole`] ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                    >
                      <option value="" disabled>
                        {{ !addRow.organization ? 'Select Organization / Office first' : 'Select Role' }}
                      </option>
                      <option
                        v-for="roleOpt in getRolesForValue(addRow.organization)"
                        :key="roleOpt"
                        :value="roleOpt"
                      >
                        {{ roleOpt }}
                      </option>
                    </select>
                    <ChevronDown class="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  <p v-if="createErrors[`addOrg_${idx}_selectedRole`]" class="text-[10px] text-rose-500 mt-1">
                    {{ createErrors[`addOrg_${idx}_selectedRole`] }}
                  </p>
                </div>

                <div v-if="addRow.selectedRole === 'Others'">
                  <label class="block text-[11px] font-semibold text-slate-700 mb-1">
                    Specify Role <span class="text-rose-500">*</span>
                  </label>
                  <div class="relative">
                    <FileText class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      v-model="addRow.customRole"
                      type="text"
                      placeholder="e.g. Member / Coordinator"
                      @input="delete createErrors[`addOrg_${idx}_customRole`]"
                      class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white transition-colors"
                      :class="createErrors[`addOrg_${idx}_customRole`] ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                    />
                  </div>
                  <p v-if="createErrors[`addOrg_${idx}_customRole`]" class="text-[10px] text-rose-500 mt-1">
                    {{ createErrors[`addOrg_${idx}_customRole`] }}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <!-- Assigned Roles (Support Multiple Roles per User Account) -->
          <div>
            <div class="flex items-center justify-between mb-1.5">
              <label class="block text-xs font-semibold text-slate-700">
                Assigned Roles <span class="text-[10px] font-normal text-slate-500">(Multi-Role Support)</span>
              </label>
              <span v-if="createPrimarySystemRole" class="text-[10px] text-blue-700 font-bold bg-blue-50 border border-blue-200 px-1.5 py-0.2 rounded">
                Primary: {{ formatRoleLabel(createPrimarySystemRole) }}
              </span>
            </div>

            <!-- Primary Role Included Banner -->
            <div v-if="createPrimarySystemRole" class="mb-2 p-2.5 rounded-xl bg-blue-50/70 border border-blue-200 flex items-center justify-between text-xs">
              <div class="flex items-center gap-2 min-w-0">
                <ShieldCheck class="w-4 h-4 text-blue-600 shrink-0" />
                <div class="min-w-0">
                  <div class="font-extrabold text-blue-950 truncate">{{ formatRoleLabel(createPrimarySystemRole) }}</div>
                  <div class="text-[10px] text-blue-700 truncate">Primary system role (assigned from selected Organization & Position)</div>
                </div>
              </div>
              <span class="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-blue-600 text-white shrink-0 shadow-2xs">Included</span>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-xl border border-slate-200 bg-slate-50/60 max-h-44 overflow-y-auto">
              <label
                v-for="roleOption in SYSTEM_ASSIGNABLE_ROLES"
                :key="roleOption.role"
                class="flex items-start gap-2 p-2 rounded-lg border transition-all select-none"
                :class="[
                  roleOption.role === createPrimarySystemRole
                    ? 'bg-blue-50/60 border-blue-200 opacity-90 cursor-default'
                    : createForm.assignedRoles.includes(roleOption.role)
                      ? 'bg-blue-50/90 border-blue-300 ring-1 ring-blue-300/60 cursor-pointer'
                      : 'bg-white border-slate-200 hover:bg-slate-100/80 cursor-pointer'
                ]"
              >
                <input
                  type="checkbox"
                  :checked="roleOption.role === createPrimarySystemRole || createForm.assignedRoles.includes(roleOption.role)"
                  :disabled="roleOption.role === createPrimarySystemRole"
                  @change="toggleCreateAssignedRole(roleOption.role)"
                  class="w-3.5 h-3.5 mt-0.5 rounded text-blue-600 focus:ring-blue-500 border-slate-300 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                />
                <div class="min-w-0 flex-1 leading-tight">
                  <div class="flex items-center gap-1.5">
                    <span class="text-[11px] font-bold text-slate-900 truncate">{{ roleOption.label }}</span>
                    <span v-if="roleOption.role === createPrimarySystemRole" class="text-[9px] font-bold text-blue-700 bg-blue-100 px-1 rounded">Primary</span>
                  </div>
                  <div class="text-[9px] text-slate-500 line-clamp-1 mt-0.5">
                    {{ roleOption.role === createPrimarySystemRole ? 'Primary role assigned automatically. No need to add another ' + roleOption.label + '.' : roleOption.description }}
                  </div>
                </div>
              </label>
            </div>
            <p class="text-[10px] text-slate-500 mt-1">
              Primary role is included automatically. Check additional roles only if this user requires multi-role access (e.g. OSD + SysAd).
            </p>
          </div>

          <!-- Date Created -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Date Created</label>
            <div class="relative">
              <Calendar class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-medium">
                {{ new Date().toISOString().split('T')[0] }}
              </div>
            </div>
          </div>

          <!-- Status -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Status <span class="text-rose-500">*</span></label>
            <div class="relative">
              <CheckCircle2 class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select id="create-status" v-model="createForm.isActive" class="w-full pl-9 pr-8 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white appearance-none transition-colors">
                <option :value="true">Active</option>
                <option :value="false">Inactive</option>
              </select>
              <ChevronDown class="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>

          <!-- Password -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Password <span class="text-rose-500">*</span></label>
            <div class="relative">
              <Lock class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="create-password"
                v-model="createForm.password"
                :type="showCreatePassword ? 'text' : 'password'"
                placeholder="Set a strong password"
                class="w-full pl-9 pr-10 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white transition-colors"
                :class="createErrors.password ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
              />
              <button type="button" @click="showCreatePassword = !showCreatePassword" class="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 transition-colors cursor-pointer">
                <EyeOff v-if="showCreatePassword" class="w-3.5 h-3.5" /><Eye v-else class="w-3.5 h-3.5" />
              </button>
            </div>
            <p v-if="createErrors.password" class="text-[10px] text-rose-500 mt-1">{{ createErrors.password }}</p>
          </div>

          <!-- Confirm Password -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Confirm Password <span class="text-rose-500">*</span></label>
            <div class="relative">
              <Lock class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="create-confirm-password"
                v-model="createForm.confirmPassword"
                :type="showCreateConfirmPassword ? 'text' : 'password'"
                placeholder="Re-enter password"
                class="w-full pl-9 pr-10 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white transition-colors"
                :class="createErrors.confirmPassword ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
              />
              <button type="button" @click="showCreateConfirmPassword = !showCreateConfirmPassword" class="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 transition-colors cursor-pointer">
                <EyeOff v-if="showCreateConfirmPassword" class="w-3.5 h-3.5" /><Eye v-else class="w-3.5 h-3.5" />
              </button>
            </div>
            <p v-if="createErrors.confirmPassword" class="text-[10px] text-rose-500 mt-1">
              {{ createErrors.confirmPassword }}
            </p>
          </div>

          <!-- Terms of Service -->
          <div class="pt-1">
            <label class="flex items-start gap-2.5 cursor-pointer group">
              <input id="create-terms" v-model="createForm.agreedToTerms" @change="delete createErrors.terms" type="checkbox" class="w-4 h-4 mt-0.5 rounded text-blue-600 focus:ring-blue-500 border-slate-300 shrink-0 cursor-pointer" />
              <span class="text-xs text-slate-600 leading-relaxed group-hover:text-slate-900 transition-colors">
                I agree to the <a href="#" class="text-blue-600 hover:underline font-semibold">Terms of Service</a> and <a href="#" class="text-blue-600 hover:underline font-semibold">Privacy Policy</a>, and confirm that I am affiliated with a recognized student organization at MSUN.
              </span>
            </label>
            <p v-if="createErrors.terms" class="text-[10px] text-rose-500 mt-1">{{ createErrors.terms }}</p>
          </div>
        </div>

        <!-- Modal Footer -->
        <div class="px-6 py-4 border-t border-slate-100 bg-slate-50/80 flex items-center justify-end gap-2.5 shrink-0">
          <button
            @click="isCreateModalOpen = false"
            class="btn-secondary"
          >
            Cancel
          </button>
          <button
            id="btn-save-create"
            @click="handleSaveCreate"
            class="btn-primary"
          >
            <UserPlus class="w-4 h-4" />
            <span>Create Account</span>
          </button>
        </div>
      </div>
    </div>

    <!-- ===================== EDIT ACCOUNT MODAL ===================== -->
    <div
      v-if="editingAccount"
      class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 overflow-y-auto"
      @click.self="requestCloseEditAccountModal"
    >
      <div class="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[90vh] my-4 animate-in fade-in zoom-in-95 duration-150">
        <!-- Modal Header -->
        <div class="p-5 border-b border-slate-800 flex items-center justify-between bg-slate-900 text-white shrink-0">
          <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold shadow-xs">
              <Edit3 class="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 class="text-sm font-bold text-white leading-tight">Edit User Account</h3>
              <p class="text-xs text-slate-400">{{ editingAccount.id }}</p>
            </div>
          </div>
          <button @click="editingAccount = null" class="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"><X class="w-5 h-5" /></button>
        </div>

        <!-- Modal Body -->
        <div class="p-6 space-y-4 overflow-y-auto flex-1">
          <!-- ID Number (Unique Sign-In Identifier) -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">
              ID Number <span class="text-rose-500">*</span>
            </label>
            <div class="relative">
              <IdCard class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="edit-student-id"
                v-model="editForm.studentId"
                type="text"
                maxlength="10"
                placeholder="e.g. 102XXXX"
                class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white font-mono font-medium transition-colors"
                :class="editErrors.studentId ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                @input="delete editErrors.studentId"
              />
            </div>
            <p v-if="editErrors.studentId" class="text-[10px] text-rose-500 mt-1">{{ editErrors.studentId }}</p>
            <p v-else class="text-[10px] text-slate-400 mt-1">Unique ID number used to sign in to the system (e.g. 102XXXX).</p>
          </div>

          <!-- First Name + Last Name -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">First Name <span class="text-rose-500">*</span></label>
              <div class="relative">
                <User class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="edit-first-name"
                  v-model="editForm.firstName"
                  type="text"
                  class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white transition-colors"
                  :class="editErrors.firstName ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                />
              </div>
              <p v-if="editErrors.firstName" class="text-[10px] text-rose-500 mt-1">{{ editErrors.firstName }}</p>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">Last Name <span class="text-rose-500">*</span></label>
              <div class="relative">
                <User class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="edit-last-name"
                  v-model="editForm.lastName"
                  type="text"
                  class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white transition-colors"
                  :class="editErrors.lastName ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                />
              </div>
              <p v-if="editErrors.lastName" class="text-[10px] text-rose-500 mt-1">{{ editErrors.lastName }}</p>
            </div>
          </div>

          <!-- Auto-Generated Username & Institutional Email Address -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div class="flex items-center justify-between mb-1.5">
                <label class="block text-xs font-semibold text-slate-700">Username</label>
                <button
                  v-if="isEditUsernameManuallyEdited || isEditEmailManuallyEdited"
                  type="button"
                  @click="handleRegenerateEditCredentials"
                  class="text-[10px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 px-1.5 py-0.2 rounded cursor-pointer transition-colors"
                  title="Re-sync username and email from First Name & Last Name"
                >
                  Re-sync
                </button>
                <span
                  v-else
                  class="text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.2 rounded"
                >
                  Auto-updated
                </span>
              </div>
              <div class="relative">
                <span class="text-xs font-bold text-slate-400 absolute left-3 top-1/2 -translate-y-1/2">@</span>
                <input
                  id="edit-username"
                  v-model="editForm.username"
                  @input="isEditUsernameManuallyEdited = true"
                  type="text"
                  placeholder="e.g. alchristian.molina"
                  class="w-full pl-8 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 focus:bg-white text-slate-800 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>

            <div>
              <div class="flex items-center justify-between mb-1.5">
                <label class="block text-xs font-semibold text-slate-700">Email Address <span class="text-rose-500">*</span></label>
                <span class="text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.2 rounded">@{{ institutionEmailDomain }}</span>
              </div>
              <div class="relative">
                <Mail class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="edit-email"
                  v-model="editForm.email"
                  @input="isEditEmailManuallyEdited = true"
                  type="email"
                  class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white transition-colors"
                  :class="editErrors.email ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                />
              </div>
              <p v-if="editErrors.email" class="text-[10px] text-rose-500 mt-1">{{ editErrors.email }}</p>
            </div>
          </div>

          <!-- Organization / Office & Sub-Organization -->
          <div :class="editHasSubOrgs ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : 'space-y-3'">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">
                Organization / Office <span class="text-rose-500">*</span>
              </label>
              <OrgSelectDropdown
                id="edit-org"
                v-model="editForm.organization"
                :offices="universityOffices"
                :student-orgs="studentOrganizations"
                :has-error="Boolean(editErrors.organization)"
                @change="handleEditOrgChange"
              />
              <p v-if="editErrors.organization" class="text-[10px] text-rose-500 mt-1">{{ editErrors.organization }}</p>
            </div>

            <!-- Sub-Organization (conditionally rendered immediately after Organization / Office) -->
            <div v-if="editHasSubOrgs">
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">
                Sub-Organization <span class="text-rose-500">*</span>
              </label>
              <div class="relative">
                <Layers class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  id="edit-sub-org"
                  v-model="editForm.subOrg"
                  @change="delete editErrors.subOrg"
                  class="w-full pl-9 pr-8 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white appearance-none transition-colors"
                  :class="editErrors.subOrg ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                >
                  <option value="" disabled>Select Sub-Organization</option>
                  <option
                    v-for="sub in editAvailableSubOrgs"
                    :key="sub.value"
                    :value="sub.value"
                  >
                    {{ sub.label }}
                  </option>
                </select>
                <ChevronDown class="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <p v-if="editErrors.subOrg" class="text-[10px] text-rose-500 mt-1">{{ editErrors.subOrg }}</p>
            </div>
          </div>

          <!-- Role & Specify Role (when Others is selected) -->
          <div :class="editIsOthersRole ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : 'space-y-3'">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">
                Role <span class="text-rose-500">*</span>
              </label>
              <div class="relative">
                <ShieldCheck class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  id="edit-role"
                  v-model="editForm.selectedRole"
                  :disabled="editIsRoleDisabled"
                  @change="handleEditRoleChange"
                  class="w-full pl-9 pr-8 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white appearance-none transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  :class="editErrors.selectedRole ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                >
                  <option value="" disabled>
                    {{ editIsRoleDisabled ? 'Select Organization / Office first' : 'Select Role' }}
                  </option>
                  <option
                    v-for="roleOpt in editAvailableRoles"
                    :key="roleOpt"
                    :value="roleOpt"
                  >
                    {{ roleOpt }}
                  </option>
                </select>
                <ChevronDown class="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <p v-if="editErrors.selectedRole" class="text-[10px] text-rose-500 mt-1">{{ editErrors.selectedRole }}</p>
            </div>

            <!-- Specify Role (conditionally rendered when Others is selected) -->
            <div v-if="editIsOthersRole">
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">
                Specify Role <span class="text-rose-500">*</span>
              </label>
              <div class="relative">
                <FileText class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="edit-specify-role"
                  v-model="editForm.customRole"
                  type="text"
                  placeholder="e.g. Committee Secretary for PPI"
                  @input="delete editErrors.customRole"
                  class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white transition-colors"
                  :class="editErrors.customRole ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                />
              </div>
              <p v-if="editErrors.customRole" class="text-[10px] text-rose-500 mt-1">{{ editErrors.customRole }}</p>
            </div>
          </div>

          <!-- Additional Organizations (Shown when a Student Organization is selected or already has additional orgs) -->
          <div v-if="editIsStudentOrg || editForm.additionalOrgs.length > 0" class="space-y-2.5">
            <div class="flex items-center justify-between gap-2">
              <div class="min-w-0">
                <label class="block text-xs font-semibold text-slate-700">
                  Other Organizations <span class="text-[10px] font-normal text-slate-500">(Optional)</span>
                </label>
                <p class="text-[10px] text-slate-500">
                  Assign additional student organizations if this person belongs to more than one organization.
                </p>
              </div>
              <button
                type="button"
                @click="addEditAdditionalOrg"
                class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-bold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition-colors cursor-pointer shrink-0"
              >
                <Plus class="w-3.5 h-3.5" />
                <span>Add Another Organization</span>
              </button>
            </div>

            <div
              v-for="(addRow, idx) in editForm.additionalOrgs"
              :key="`edit-add-org-${idx}`"
              class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5"
            >
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
                  <Building2 class="w-3.5 h-3.5 text-blue-600" />
                  <span>Additional Organization #{{ idx + 1 }}</span>
                </span>
                <button
                  type="button"
                  @click="removeEditAdditionalOrg(idx)"
                  class="inline-flex items-center gap-1 text-[10px] font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 px-2 py-0.5 rounded-lg transition-colors cursor-pointer"
                  title="Remove organization"
                >
                  <Trash2 class="w-3 h-3" />
                  <span>Remove</span>
                </button>
              </div>

              <div :class="getSubOrgsForValue(addRow.organization).length > 0 ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : 'space-y-2.5'">
                <div>
                  <label class="block text-[11px] font-semibold text-slate-700 mb-1">
                    Student Organization <span class="text-rose-500">*</span>
                  </label>
                  <OrgSelectDropdown
                    :id="`edit-add-org-${idx}`"
                    v-model="addRow.organization"
                    :offices="[]"
                    :student-orgs="studentOrganizations"
                    :has-error="Boolean(editErrors[`addOrg_${idx}_organization`])"
                    @change="handleEditAdditionalOrgChange(idx)"
                  />
                  <p v-if="editErrors[`addOrg_${idx}_organization`]" class="text-[10px] text-rose-500 mt-1">
                    {{ editErrors[`addOrg_${idx}_organization`] }}
                  </p>
                </div>

                <div v-if="getSubOrgsForValue(addRow.organization).length > 0">
                  <label class="block text-[11px] font-semibold text-slate-700 mb-1">
                    Sub-Organization <span class="text-rose-500">*</span>
                  </label>
                  <div class="relative">
                    <Layers class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      v-model="addRow.subOrg"
                      @change="delete editErrors[`addOrg_${idx}_subOrg`]"
                      class="w-full pl-9 pr-8 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white appearance-none transition-colors"
                      :class="editErrors[`addOrg_${idx}_subOrg`] ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                    >
                      <option value="" disabled>Select Sub-Organization</option>
                      <option
                        v-for="sub in getSubOrgsForValue(addRow.organization)"
                        :key="sub.value"
                        :value="sub.value"
                      >
                        {{ sub.label }}
                      </option>
                    </select>
                    <ChevronDown class="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  <p v-if="editErrors[`addOrg_${idx}_subOrg`]" class="text-[10px] text-rose-500 mt-1">
                    {{ editErrors[`addOrg_${idx}_subOrg`] }}
                  </p>
                </div>
              </div>

              <div :class="addRow.selectedRole === 'Others' ? 'grid grid-cols-1 sm:grid-cols-2 gap-2.5' : 'space-y-2.5'">
                <div>
                  <label class="block text-[11px] font-semibold text-slate-700 mb-1">
                    Role <span class="text-rose-500">*</span>
                  </label>
                  <div class="relative">
                    <ShieldCheck class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      v-model="addRow.selectedRole"
                      :disabled="!addRow.organization"
                      @change="handleEditAdditionalRoleChange(idx)"
                      class="w-full pl-9 pr-8 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white appearance-none transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                      :class="editErrors[`addOrg_${idx}_selectedRole`] ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                    >
                      <option value="" disabled>
                        {{ !addRow.organization ? 'Select Organization / Office first' : 'Select Role' }}
                      </option>
                      <option
                        v-for="roleOpt in getRolesForValue(addRow.organization)"
                        :key="roleOpt"
                        :value="roleOpt"
                      >
                        {{ roleOpt }}
                      </option>
                    </select>
                    <ChevronDown class="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  <p v-if="editErrors[`addOrg_${idx}_selectedRole`]" class="text-[10px] text-rose-500 mt-1">
                    {{ editErrors[`addOrg_${idx}_selectedRole`] }}
                  </p>
                </div>

                <div v-if="addRow.selectedRole === 'Others'">
                  <label class="block text-[11px] font-semibold text-slate-700 mb-1">
                    Specify Role <span class="text-rose-500">*</span>
                  </label>
                  <div class="relative">
                    <FileText class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      v-model="addRow.customRole"
                      type="text"
                      placeholder="e.g. Member / Coordinator"
                      @input="delete editErrors[`addOrg_${idx}_customRole`]"
                      class="w-full pl-9 pr-3 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white transition-colors"
                      :class="editErrors[`addOrg_${idx}_customRole`] ? 'border-rose-400 ring-1 ring-rose-200 bg-rose-50/20' : 'border-slate-200'"
                    />
                  </div>
                  <p v-if="editErrors[`addOrg_${idx}_customRole`]" class="text-[10px] text-rose-500 mt-1">
                    {{ editErrors[`addOrg_${idx}_customRole`] }}
                  </p>
                </div>
              </div>
            </div>
          </div>

          <!-- Multiple Assigned Roles (Add or Remove Roles on Existing Account) -->
          <div>
            <div class="flex items-center justify-between mb-1.5">
              <label class="block text-xs font-semibold text-slate-700">
                Assigned Roles <span class="text-[10px] font-normal text-slate-500">(Multi-Role Support)</span>
              </label>
              <span v-if="editPrimarySystemRole" class="text-[10px] text-blue-700 font-bold bg-blue-50 border border-blue-200 px-1.5 py-0.2 rounded">
                Primary: {{ formatRoleLabel(editPrimarySystemRole) }}
              </span>
            </div>

            <!-- Primary Role Included Banner -->
            <div v-if="editPrimarySystemRole" class="mb-2 p-2.5 rounded-xl bg-blue-50/70 border border-blue-200 flex items-center justify-between text-xs">
              <div class="flex items-center gap-2 min-w-0">
                <ShieldCheck class="w-4 h-4 text-blue-600 shrink-0" />
                <div class="min-w-0">
                  <div class="font-extrabold text-blue-950 truncate">{{ formatRoleLabel(editPrimarySystemRole) }}</div>
                  <div class="text-[10px] text-blue-700 truncate">Primary system role (assigned from selected Organization & Position)</div>
                </div>
              </div>
              <span class="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-blue-600 text-white shrink-0 shadow-2xs">Included</span>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-xl border border-slate-200 bg-slate-50/60 max-h-44 overflow-y-auto">
              <label
                v-for="roleOption in SYSTEM_ASSIGNABLE_ROLES"
                :key="roleOption.role"
                class="flex items-start gap-2 p-2 rounded-lg border transition-all select-none"
                :class="[
                  roleOption.role === editPrimarySystemRole
                    ? 'bg-blue-50/60 border-blue-200 opacity-90 cursor-default'
                    : editForm.assignedRoles.includes(roleOption.role)
                      ? 'bg-blue-50/90 border-blue-300 ring-1 ring-blue-300/60 cursor-pointer'
                      : 'bg-white border-slate-200 hover:bg-slate-100/80 cursor-pointer'
                ]"
              >
                <input
                  type="checkbox"
                  :checked="roleOption.role === editPrimarySystemRole || editForm.assignedRoles.includes(roleOption.role)"
                  :disabled="roleOption.role === editPrimarySystemRole"
                  @change="toggleEditAssignedRole(roleOption.role)"
                  class="w-3.5 h-3.5 mt-0.5 rounded text-blue-600 focus:ring-blue-500 border-slate-300 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                />
                <div class="min-w-0 flex-1 leading-tight">
                  <div class="flex items-center gap-1.5">
                    <span class="text-[11px] font-bold text-slate-900 truncate">{{ roleOption.label }}</span>
                    <span v-if="roleOption.role === editPrimarySystemRole" class="text-[9px] font-bold text-blue-700 bg-blue-100 px-1 rounded">Primary</span>
                  </div>
                  <div class="text-[9px] text-slate-500 line-clamp-1 mt-0.5">
                    {{ roleOption.role === editPrimarySystemRole ? 'Primary role assigned automatically. No need to add another ' + roleOption.label + '.' : roleOption.description }}
                  </div>
                </div>
              </label>
            </div>
            <p class="text-[10px] text-slate-500 mt-1">
              Primary role is included automatically. Check additional roles only if this user requires multi-role access (e.g. OSD + SysAd).
            </p>
          </div>

          <!-- Date Created -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Date Created</label>
            <div class="relative">
              <Calendar class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-medium">
                {{ formatAccountCreatedDate(editingAccount.createdDate, editingAccount.email) }}
              </div>
            </div>
          </div>

          <!-- Status -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Status <span class="text-rose-500">*</span></label>
            <div class="relative">
              <CheckCircle2 class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select id="edit-status" v-model="editForm.isActive" class="w-full pl-9 pr-8 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50 focus:bg-white appearance-none transition-colors">
                <option :value="true">Active</option>
                <option :value="false">Inactive</option>
              </select>
              <ChevronDown class="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>

          <!-- Optional Admin Password Reset -->
          <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
            <div class="flex items-center justify-between">
              <label class="block text-xs font-semibold text-slate-700">
                Reset Password <span class="text-[10px] font-normal text-slate-500">(Optional — leave blank to keep current hash)</span>
              </label>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div class="relative">
                  <Lock class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    v-model="editForm.newPassword"
                    :type="showEditPassword ? 'text' : 'password'"
                    placeholder="New password (min 8 chars)"
                    @input="delete editErrors.newPassword"
                    class="w-full pl-9 pr-9 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white transition-colors"
                    :class="editErrors.newPassword ? 'border-rose-400 ring-1 ring-rose-200' : 'border-slate-200'"
                  />
                  <button
                    type="button"
                    @click="showEditPassword = !showEditPassword"
                    class="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <EyeOff v-if="showEditPassword" class="w-3.5 h-3.5" /><Eye v-else class="w-3.5 h-3.5" />
                  </button>
                </div>
                <p v-if="editErrors.newPassword" class="text-[10px] text-rose-500 mt-1">{{ editErrors.newPassword }}</p>
              </div>
              <div>
                <div class="relative">
                  <Lock class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    v-model="editForm.confirmNewPassword"
                    :type="showEditConfirmPassword ? 'text' : 'password'"
                    placeholder="Confirm new password"
                    @input="delete editErrors.confirmNewPassword"
                    class="w-full pl-9 pr-9 py-2 text-xs border rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white transition-colors"
                    :class="editErrors.confirmNewPassword ? 'border-rose-400 ring-1 ring-rose-200' : 'border-slate-200'"
                  />
                  <button
                    type="button"
                    @click="showEditConfirmPassword = !showEditConfirmPassword"
                    class="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <EyeOff v-if="showEditConfirmPassword" class="w-3.5 h-3.5" /><Eye v-else class="w-3.5 h-3.5" />
                  </button>
                </div>
                <p v-if="editErrors.confirmNewPassword" class="text-[10px] text-rose-500 mt-1">{{ editErrors.confirmNewPassword }}</p>
              </div>
            </div>
          </div>
        </div>

        <!-- Modal Footer -->
        <div class="px-6 py-4 border-t border-slate-100 bg-slate-50/80 flex items-center justify-end gap-2.5 shrink-0">
          <button
            @click="editingAccount = null"
            class="btn-secondary"
          >
            Cancel
          </button>
          <button
            id="btn-save-edit"
            @click="handleSaveEdit"
            class="btn-primary"
          >
            <Save class="w-4 h-4" />
            <span>Save Changes</span>
          </button>
        </div>
      </div>
    </div>

    <!-- ===================== VIEW USER PROFILE MODAL ===================== -->
    <div
      v-if="viewingAccount"
      class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-start justify-center p-4 z-50 overflow-y-auto"
      @click.self="viewingAccount = null"
    >
      <div class="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 my-6">
        <!-- Unified Header matching Admin standard -->
        <div class="p-5 border-b border-slate-800 flex items-center justify-between bg-slate-900 text-white">
          <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold shadow-xs">
              <User class="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 class="text-sm font-bold text-white leading-tight">View User Profile</h3>
              <p class="text-xs text-slate-400">{{ viewingAccount.id }}</p>
            </div>
          </div>
          <button @click="viewingAccount = null" class="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer">
            <X class="w-5 h-5" />
          </button>
        </div>

        <div class="p-6 space-y-4">
          <!-- User Summary Profile Card -->
          <div class="flex items-center gap-3.5 p-3.5 bg-slate-50 border border-slate-200/80 rounded-xl">
            <div
              class="w-12 h-12 rounded-xl font-black text-sm flex items-center justify-center text-white shadow-xs shrink-0 overflow-hidden"
              :class="isCustomAvatarUrl(viewingAccount.avatar) ? 'bg-slate-100 border border-slate-200' : (viewingAccount.isActive ? 'bg-blue-600' : 'bg-slate-400')"
            >
              <img
                v-if="isCustomAvatarUrl(viewingAccount.avatar)"
                :src="viewingAccount.avatar"
                :alt="getDisplayName(viewingAccount)"
                class="w-full h-full object-cover"
              />
              <span v-else>{{ getInitials(viewingAccount) }}</span>
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 flex-wrap">
                <h4 class="text-sm font-bold text-slate-900 truncate">{{ getDisplayName(viewingAccount) }}</h4>
                <span
                  class="text-[10px] font-bold px-2 py-0.5 rounded-full border"
                  :class="viewingAccount.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'"
                >
                  {{ viewingAccount.isActive ? 'Active' : 'Deactivated' }}
                </span>
                <span class="text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-md">
                  {{ getAccountDisplayRole(viewingAccount) }}
                </span>
              </div>
              <p class="text-xs text-slate-500 truncate mt-0.5 font-medium flex items-center gap-1.5 flex-wrap">
                <span class="text-slate-500 font-normal">Organization:</span>
                <span class="font-semibold text-slate-800">{{ getUserActualOrg(viewingAccount) }}</span>
                <span v-if="isUserInSubOrg(viewingAccount)" class="text-[10px] font-medium text-slate-600 bg-slate-100 border border-slate-200 px-1.5 py-0.5 rounded">
                  Under: <strong class="text-slate-800">{{ getUserParentOrg(viewingAccount) }}</strong>
                </span>
              </p>
            </div>
          </div>

          <!-- ID Number (Sign-in ID) -->
          <div v-if="viewingAccount.studentId">
            <div class="flex items-center justify-between mb-1.5">
              <label class="block text-xs font-semibold text-slate-700">ID Number</label>
              <span class="text-[10px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.2 rounded">Sign-In ID</span>
            </div>
            <div class="relative">
              <IdCard class="w-3.5 h-3.5 text-blue-600 absolute left-3 top-1/2 -translate-y-1/2" />
              <div class="w-full pl-9 pr-3 py-2 text-xs border border-blue-200 bg-blue-50/50 rounded-xl text-blue-900 font-mono font-bold truncate">
                {{ viewingAccount.studentId }}
              </div>
            </div>
          </div>

          <!-- First Name + Last Name -->
          <div class="grid grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">First Name</label>
              <div class="relative">
                <User class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-medium truncate">
                  {{ viewingAccount.firstName || (viewingAccount.name ? viewingAccount.name.split(' ')[0] : '') || '-' }}
                </div>
              </div>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">Last Name</label>
              <div class="relative">
                <User class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-medium truncate">
                  {{ viewingAccount.lastName || (viewingAccount.name ? viewingAccount.name.split(' ').slice(1).join(' ') : '') || '-' }}
                </div>
              </div>
            </div>
          </div>

          <!-- Username + Email Address -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div v-if="viewingAccount.username">
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">Username</label>
              <div class="relative">
                <span class="text-xs font-bold text-slate-400 absolute left-3 top-1/2 -translate-y-1/2">@</span>
                <div class="w-full pl-8 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-mono truncate">
                  {{ viewingAccount.username }}
                </div>
              </div>
            </div>
            <div :class="viewingAccount.username ? '' : 'sm:col-span-2'">
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">Email Address</label>
              <div class="relative">
                <Mail class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-mono truncate">
                  {{ viewingAccount.email }}
                </div>
              </div>
            </div>
          </div>

          <!-- Organization / Office + Sub-Organization -->
          <div :class="isUserInSubOrg(viewingAccount) ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : 'space-y-3'">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">
                {{ isUserInSubOrg(viewingAccount) ? 'Actual Organization' : 'Organization / Office' }}
              </label>
              <div class="relative">
                <Building2 class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-medium truncate">
                  {{ getUserActualOrg(viewingAccount) }}
                </div>
              </div>
            </div>
            <div v-if="isUserInSubOrg(viewingAccount)">
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">Parent Organization</label>
              <div class="relative">
                <Layers class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-medium truncate">
                  {{ getUserParentOrg(viewingAccount) }}
                </div>
              </div>
            </div>
          </div>

          <!-- Additional Organizations (View Mode) -->
          <div v-if="viewingAccount.additionalOrganizations && viewingAccount.additionalOrganizations.length > 0">
            <div class="flex items-center justify-between mb-1.5">
              <label class="block text-xs font-semibold text-slate-700">Additional Organizations</label>
              <span class="text-[10px] text-indigo-700 font-bold bg-indigo-50 border border-indigo-200 px-1.5 py-0.2 rounded">
                +{{ viewingAccount.additionalOrganizations.length }} {{ viewingAccount.additionalOrganizations.length > 1 ? 'Organizations' : 'Organization' }}
              </span>
            </div>
            <div class="space-y-1.5 p-2.5 rounded-xl border border-slate-200 bg-slate-50">
              <div
                v-for="(addOrg, idx) in viewingAccount.additionalOrganizations"
                :key="`view-add-org-${idx}`"
                class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-xs"
              >
                <div class="flex items-center gap-1.5 min-w-0">
                  <Building2 class="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span class="font-bold text-slate-800 truncate">{{ addOrg.actualOrg }}</span>
                  <span v-if="addOrg.subOrg && addOrg.parentOrg && addOrg.subOrg !== addOrg.parentOrg" class="text-[10px] text-slate-500 truncate">
                    ({{ addOrg.parentOrg }})
                  </span>
                </div>
                <span class="text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 px-2 py-0.5 rounded-md shrink-0">
                  {{ addOrg.displayRole }}
                </span>
              </div>
            </div>
          </div>

          <!-- Role & System Access Level -->
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">Designation / Role</label>
              <div class="relative">
                <ShieldCheck class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-medium truncate">
                  {{ getAccountDisplayRole(viewingAccount) }}
                </div>
              </div>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-700 mb-1.5">System Access Level</label>
              <div class="relative">
                <ShieldCheck class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-medium truncate">
                  {{ viewingAccount.role }}
                </div>
              </div>
            </div>
          </div>

          <!-- All Assigned Roles -->
          <div>
            <div class="flex items-center justify-between mb-1.5">
              <label class="block text-xs font-semibold text-slate-700">All Assigned Roles</label>
              <span class="text-[10px] text-blue-700 font-bold bg-blue-50 border border-blue-200 px-1.5 py-0.2 rounded">
                {{ getUserAssignedRoles(viewingAccount).length }} {{ getUserAssignedRoles(viewingAccount).length > 1 ? 'Roles Assigned' : 'Role Assigned' }}
              </span>
            </div>
            <div class="flex flex-wrap gap-1.5 p-2.5 rounded-xl border border-slate-200 bg-slate-50">
              <span
                v-for="r in getUserAssignedRoles(viewingAccount)"
                :key="r"
                class="text-xs font-semibold px-2.5 py-1 rounded-lg bg-white text-blue-900 border border-slate-200 flex items-center gap-1.5 shadow-2xs"
              >
                <ShieldCheck class="w-3.5 h-3.5 text-blue-600" />
                <span>{{ formatRoleLabel(r) }}</span>
                <span v-if="r === viewingAccount.role" class="text-[9px] bg-blue-600 text-white px-1.5 py-0.2 rounded font-bold">Active</span>
              </span>
            </div>
          </div>

          <!-- Date Created -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Date Created</label>
            <div class="relative">
              <Calendar class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 font-medium">
                {{ formatAccountCreatedDate(viewingAccount.createdDate, viewingAccount.email) }}
              </div>
            </div>
          </div>

          <!-- Status -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Status</label>
            <div class="relative">
              <CheckCircle2 class="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-800 flex items-center">
                <span
                  class="text-[10px] font-bold px-2.5 py-0.5 rounded-full border"
                  :class="viewingAccount.isActive ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'"
                >
                  {{ viewingAccount.isActive ? 'Active' : 'Inactive' }}
                </span>
              </div>
            </div>
          </div>

          <!-- Password Security Status (Plaintext passwords & hashes are never exposed) -->
          <div>
            <label class="block text-xs font-semibold text-slate-700 mb-1.5">Password Security</label>
            <div class="relative flex items-center">
              <Lock class="w-3.5 h-3.5 text-emerald-600 absolute left-3 top-1/2 -translate-y-1/2" />
              <div class="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl bg-slate-50 text-slate-700 font-medium flex items-center justify-between">
                <span>Protected (bcrypt hash stored on server)</span>
                <span class="text-[10px] font-bold text-slate-500">Use Edit Account to reset</span>
              </div>
            </div>
          </div>
        </div>

        <div class="px-6 py-4 border-t border-slate-100 bg-slate-50/80 flex items-center justify-between gap-2.5">
          <button
            @click="handleToggle(viewingAccount)"
            class="btn-sm"
            :class="viewingAccount.isActive ? 'btn-danger' : 'btn-success'"
          >
            <PowerOff v-if="viewingAccount.isActive" class="w-3.5 h-3.5" />
            <Power v-else class="w-3.5 h-3.5" />
            <span>{{ viewingAccount.isActive ? 'Deactivate Account' : 'Activate Account' }}</span>
          </button>
          <div class="flex items-center gap-2">
            <button
              @click="handleOpenEdit(viewingAccount); viewingAccount = null"
              class="btn-warning btn-sm cursor-pointer"
            >
              <Edit3 class="w-3.5 h-3.5" />
              <span>Edit Account</span>
            </button>
            <button
              @click="viewingAccount = null"
              class="btn-secondary btn-sm cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- ===================== DEACTIVATION CONFIRMATION MODAL ===================== -->
    <div
      v-if="deactivatingAccount"
      class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 overflow-y-auto"
      @click.self="cancelDeactivateAccount"
    >
      <div class="bg-white rounded-3xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 my-6">
        
        <!-- Header -->
        <div 
          class="p-5 border-b flex items-center justify-between"
          :class="accountPendingActivities.length > 0 ? 'bg-amber-500 text-white border-amber-600' : 'bg-slate-900 text-white border-slate-800'"
        >
          <div class="flex items-center gap-3">
            <div 
              class="w-10 h-10 rounded-2xl flex items-center justify-center font-bold shadow-xs shrink-0"
              :class="accountPendingActivities.length > 0 ? 'bg-white/20 text-white' : 'bg-rose-600 text-white'"
            >
              <AlertTriangle v-if="accountPendingActivities.length > 0" class="w-5 h-5 text-white" />
              <PowerOff v-else class="w-5 h-5 text-white" />
            </div>
            <div>
              <h3 class="text-sm font-bold leading-tight">
                {{ accountPendingActivities.length > 0 ? 'Active Activities Detected' : 'Confirm Account Deactivation' }}
              </h3>
              <p class="text-xs opacity-90">
                {{ accountPendingActivities.length > 0 ? 'Review pending initiatives before deactivating' : 'Administrative confirmation required' }}
              </p>
            </div>
          </div>
          <button 
            @click="cancelDeactivateAccount" 
            class="p-1.5 rounded-lg text-white/80 hover:text-white hover:bg-black/20 transition-colors cursor-pointer"
          >
            <X class="w-5 h-5" />
          </button>
        </div>

        <div class="p-6 space-y-4">
          <!-- Target Account Info Box -->
          <div class="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 flex items-center gap-3">
            <div class="w-11 h-11 rounded-2xl bg-slate-900 text-white font-extrabold flex items-center justify-center shrink-0 text-sm">
              {{ getInitials(deactivatingAccount) }}
            </div>
            <div class="min-w-0 flex-1">
              <h4 class="text-sm font-bold text-slate-900 truncate">{{ getDisplayName(deactivatingAccount) }}</h4>
              <p class="text-xs text-slate-500 truncate">{{ formatUserRole(deactivatingAccount) }} &bull; {{ deactivatingAccount.email }}</p>
              <p class="text-[11px] text-blue-700 font-semibold truncate">{{ getOrgNameById(deactivatingAccount.orgId) }}</p>
            </div>
          </div>

          <!-- Pending Activities Warning Section -->
          <div v-if="accountPendingActivities.length > 0" class="space-y-3">
            <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2.5">
              <AlertTriangle class="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div class="leading-relaxed">
                <strong class="font-bold">Attention:</strong> This account has
                <span class="font-black text-amber-950">{{ accountPendingActivities.length }} active or pending activity proposal(s)</span>
                that have not yet been approved or fully implemented:
              </div>
            </div>

            <!-- List of Pending/Active Activities -->
            <div class="space-y-2 max-h-52 overflow-y-auto pr-1">
              <div
                v-for="act in accountPendingActivities"
                :key="act.id"
                class="p-3 rounded-xl border border-slate-200 bg-white hover:border-amber-400 transition-colors text-xs"
              >
                <div class="flex items-center justify-between gap-2 mb-1">
                  <span class="font-bold text-slate-900 truncate">{{ act.title }}</span>
                  <span 
                    class="text-[9px] font-extrabold px-2 py-0.5 rounded-full shrink-0"
                    :class="act.status === 'Approved' ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-800'"
                  >
                    {{ act.status }}
                  </span>
                </div>
                <div class="flex items-center justify-between text-[11px] text-slate-500">
                  <span class="flex items-center gap-1">
                    <Calendar class="w-3 h-3 text-slate-400" />
                    <span>{{ act.startDate }}</span>
                  </span>
                  <span class="font-bold text-slate-700">₱{{ (act.budget || 0).toLocaleString() }}</span>
                </div>
              </div>
            </div>

            <p class="text-xs text-rose-700 font-medium leading-relaxed bg-rose-50/70 p-2.5 rounded-xl border border-rose-200">
              ⚠️ Deactivating this account will prevent the user from logging in, editing proposals, or managing workflow requirements.
            </p>
          </div>

          <div v-else class="p-4 rounded-xl bg-slate-50 border border-slate-200/80 text-center text-xs text-slate-600">
            <CheckCircle2 class="w-6 h-6 text-emerald-600 mx-auto mb-1.5" />
            <p class="font-semibold text-slate-800">No active pending activities linked.</p>
            <p class="text-[11px] text-slate-500 mt-0.5">This user has no incomplete proposals or unresolved tasks in the system.</p>
          </div>
        </div>

        <!-- Footer Actions -->
        <div class="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-3">
          <button
            type="button"
            @click="cancelDeactivateAccount"
            class="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            @click="confirmDeactivateAccount"
            class="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-colors shadow-sm cursor-pointer flex items-center gap-1.5"
          >
            <PowerOff class="w-3.5 h-3.5" />
            <span>Confirm Deactivation</span>
          </button>
        </div>

      </div>
    </div>
  </div>
</template>
