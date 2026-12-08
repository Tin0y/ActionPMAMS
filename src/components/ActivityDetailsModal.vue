<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { ModuleType, Activity, ActivityDesignForm, ActivityAccomplishmentForm, UserAccount, WorkflowHistoryRecord } from '../types';
import { 
  X, 
  Clock, 
  CheckCircle2,
  XCircle,
  RotateCcw,
  GitCommit,
  Minimize2,
  Maximize2,
  FileText,
  FileEdit,
  Award,
  Info,
  Calendar,
  Coins,
  Users,
  MapPin,
  ExternalLink,
  Edit3,
  Building2,
  Target,
  Sparkles,
  ShieldCheck,
  CheckSquare,
  Heart,
  LayoutGrid,
  Folder,
  Mail,
  Send,
  AlertTriangle,
  Lock,
  Eye,
  Printer,
  Download,
  Loader2,
  FileDown,
  Paperclip,
  Image as ImageIcon
} from 'lucide-vue-next';
import { ORGANIZATIONS, isCollegeOrg, evaluateStepPermission, canOrgConfirmExternalClearance, isStudentOrgForActivity, getWorkflowTimelineForOrg } from '../data/initialData';
import { apiService } from '../services/api';
import { notificationService } from '../services/notificationService';
import { getOptionLabelsByCategory, getEmailDomain } from '../services/optionsService';
import { runWithActionLoading } from '../services/actionLoading';
import {
  getAttachmentName,
  getAttachmentUrl,
  buildFileActionUrl,
  isImageAttachment
} from '../services/fileService';
import ActivityApprovalTimeline from './ActivityApprovalTimeline.vue';
import ActivityDesignFormModal from './ActivityDesignFormModal.vue';
import ActivityAccomplishmentFormModal from './ActivityAccomplishmentFormModal.vue';
import DadDocumentModal from './DadDocumentModal.vue';
import AccomplishmentDocumentModal from './AccomplishmentDocumentModal.vue';
import OrgBadge from './OrgBadge.vue';
import { buildDraftKey, loadLocalDraft } from '../utils/draftStorage';
import {
  getDadControlNo,
  resolveDadPreparedBySignatory,
  resolveDadOrgAcronym,
  resolveDadPoeLine
} from '../utils/dadSignatories';
import {
  getAccomplishmentControlNo,
  resolvePreparedBySignatory,
  resolveReviewedBySignatory,
  resolveRecordedBySignatory
} from '../utils/accomplishmentExport';

const props = withDefaults(
  defineProps<{
    activity: Activity | null;
    currentModule?: ModuleType;
    currentUser?: UserAccount | null;
    userAccounts?: UserAccount[];
    allActivities?: Activity[];
  }>(),
  {
    currentModule: 'approval_management',
    currentUser: null,
    userAccounts: () => [],
    allActivities: () => []
  }
);

const isApprovalModule = computed(() => {
  return props.currentModule === 'approval_management';
});

const isCollege = computed(() => isCollegeOrg(props.activity?.orgId));
const maxStages = computed(() => (isCollege.value ? 7 : 6));

// Institutional route stages: OVCSAS approval must precede Accomplishment Report filing
const ovcsasStageId = computed(() => (isCollege.value ? 5 : 4));
const accomplishmentStageId = computed(() => (isCollege.value ? 6 : 5));

const isDadCompleted = computed(() => Boolean(props.activity?.designForm?.isCompleted));

const isApproved = computed(() => {
  if (!props.activity || !isDadCompleted.value) return false;
  const max = maxStages.value;
  const finalStep = props.activity.timeline?.find(s => s.id === max);
  if (finalStep?.status === 'completed') return true;
  if (props.activity.timeline && props.activity.timeline.length > 0 && props.activity.timeline.every(s => s.status === 'completed')) {
    return true;
  }
  return false;
});

const isDeferred = computed(() => {
  if (!isDadCompleted.value) return false;
  return props.activity?.status === 'DEFERRED' || 
         props.activity?.status === 'DEFERRED FOR REVISION' || 
         props.activity?.approvalStatus === 'Deferred' ||
         props.activity?.approvalStage === 'DEFERRED FOR REVISION';
});

const isDadApprovedByOvcsas = computed(() => {
  if (!props.activity || !isDadCompleted.value) return false;
  if (isApproved.value) return true;

  const timeline = props.activity.timeline || [];
  const ovcsasStep = timeline.find(s => s.id === ovcsasStageId.value);
  if (ovcsasStep && ovcsasStep.status === 'completed') return true;

  const inProgressStep = timeline.find(s => s.status === 'in_progress');
  if (inProgressStep && inProgressStep.id >= accomplishmentStageId.value) return true;

  return false;
});

const isDraft = computed(() => {
  if (!props.activity) return false;
  if (isApproved.value) return false;
  if (isDeferred.value) return false;
  return !isDadCompleted.value || props.activity.status === 'Draft' || props.activity.status === 'DRAFT' || props.activity.workflowStatus === 'DRAFT';
});

const isOrgUser = computed(() => {
  return isStudentOrgForActivity(props.currentUser, props.activity);
});

const canEditDadForm = computed(() => {
  if (!props.activity || !isOrgUser.value) return false;
  if (props.activity.designForm?.isCompleted) return false;
  if (props.activity.status === 'Rejected' || props.activity.approvalStatus === 'Rejected') return false;
  return true;
});

// Organization can ONLY fill accomplishment report once OVCSAS approves and before submission
const canFillAccomplishment = computed(() => {
  if (!props.activity || !isStudentOrgForActivity(props.currentUser, props.activity)) {
    return false;
  }
  if (props.activity.accomplishmentForm?.isCompleted) return false;
  if (props.activity.status === 'Rejected' || props.activity.approvalStatus === 'Rejected') return false;
  return isDadApprovedByOvcsas.value;
});

const activeStagePermission = computed(() => {
  if (!props.activity) return { canApprove: false, canDefer: false, reason: '', expectedTitle: '' };
  if (isDeferred.value) {
    return {
      canApprove: false,
      canDefer: false,
      reason: `Activity is deferred for revision and returned to ${props.activity.orgId}.`,
      expectedTitle: `${props.activity.orgId} Organization (Revision Required)`
    };
  }
  if (!isDadCompleted.value) {
    return {
      canApprove: false,
      canDefer: false,
      reason: 'Detailed Activity Design (DAD) form must be filled out and submitted before approval.',
      expectedTitle: `${props.activity.orgId} Organization (DAD Form Required)`
    };
  }
  const currentTimeline = props.activity.timeline || [];
  const inProgressStep = currentTimeline.find(s => s.status === 'in_progress');
  const stageId = inProgressStep ? inProgressStep.id : 1;
  return evaluateStepPermission(props.currentUser, props.activity, stageId);
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'toggleStatus', activityId: string): void;
  (e: 'updateActivity', updated: Activity, skipBackendCrud?: boolean): void;
  (e: 'switchUser', user: UserAccount): void;
  (e: 'showToast', title: string, message?: string, type?: 'success' | 'info' | 'warning'): void;
}>();

const activeTab = ref<'timeline' | 'design' | 'accomplishment'>('timeline');
const isDesignFormOpen = ref(false);
const isAccomplishmentFormOpen = ref(false);
const isDadDocumentModalOpen = ref(false);
const isMinimized = ref(false);
const draftRefreshTick = ref(0);
const isAdvancingStep = ref(false);

const effectiveDadForm = computed<Partial<ActivityDesignForm>>(() => {
  void draftRefreshTick.value;
  if (!props.activity) return {};
  const dbForm = props.activity.designForm || {};
  if (!props.activity.designForm?.isCompleted && canEditDadForm.value) {
    const draft = loadLocalDraft<{ form: ActivityDesignForm; step: number }>(
      buildDraftKey(props.currentUser?.id, 'dad_form', props.activity.id)
    );
    if (draft?.data?.form) {
      return { ...dbForm, ...draft.data.form };
    }
  }
  return dbForm;
});

const dadFormOverridesPayload = computed<Partial<ActivityDesignForm> | undefined>(() => {
  return Object.keys(effectiveDadForm.value).length > 0 ? effectiveDadForm.value : undefined;
});

const hasActiveDadData = computed(() => Boolean(dadFormOverridesPayload.value));
const dadControlNo = computed(() => getDadControlNo(props.activity, effectiveDadForm.value));
const dadPreparedSig = computed(() =>
  props.activity
    ? resolveDadPreparedBySignatory(props.activity, effectiveDadForm.value)
    : { name: '—', role: 'Organization Officer' }
);
const dadPoeLine = computed(() => resolveDadPoeLine(effectiveDadForm.value));
const dadDurationDisplay = computed(() => {
  const raw = String(effectiveDadForm.value.durationDays ?? '').trim();
  if (!raw) return '1 day';
  return /day/i.test(raw) ? raw : `${raw} ${Number(raw) === 1 ? 'day' : 'days'}`;
});
const dadBudgetTotal = computed(() => {
  if (effectiveDadForm.value.budgetaryRequirements?.length) {
    return effectiveDadForm.value.budgetaryRequirements.reduce(
      (sum: number, item: any) => sum + (Number(item.amount) || 0),
      0
    );
  }
  return Number(effectiveDadForm.value.proposedBudget ?? props.activity?.budget ?? props.activity?.amount ?? 0);
});
const dadObjectivesDisplay = computed<string[]>(() => {
  if (effectiveDadForm.value.objectivesList?.filter(Boolean).length) {
    return effectiveDadForm.value.objectivesList.filter(Boolean);
  }
  if (effectiveDadForm.value.objectives) {
    return effectiveDadForm.value.objectives.split('\n').filter(Boolean);
  }
  return [];
});
const dadOutputsDisplay = computed<string[]>(() => {
  if (effectiveDadForm.value.expectedOutputsList?.filter(Boolean).length) {
    return effectiveDadForm.value.expectedOutputsList.filter(Boolean);
  }
  if (effectiveDadForm.value.expectedOutput) {
    return effectiveDadForm.value.expectedOutput.split('\n').filter(Boolean);
  }
  return [];
});

const effectiveAccomplishmentForm = computed<Partial<ActivityAccomplishmentForm>>(() => {
  void draftRefreshTick.value;
  if (!props.activity) return {};
  const dbForm = props.activity.accomplishmentForm || {};
  if (!props.activity.accomplishmentForm?.isCompleted && canFillAccomplishment.value) {
    const draft = loadLocalDraft<{ form: ActivityAccomplishmentForm; step: number }>(
      buildDraftKey(props.currentUser?.id, 'acr_form', props.activity.id)
    );
    if (draft?.data?.form) {
      return { ...dbForm, ...draft.data.form };
    }
  }
  return dbForm;
});

const accompFormOverridesPayload = computed<Partial<ActivityAccomplishmentForm> | undefined>(() => {
  return Object.keys(effectiveAccomplishmentForm.value).length > 0 ? effectiveAccomplishmentForm.value : undefined;
});

const hasAccomplishmentContent = computed(() =>
  Boolean(props.activity?.accomplishmentForm?.isCompleted || accompFormOverridesPayload.value)
);
const accompControlNo = computed(() =>
  getAccomplishmentControlNo(props.activity, effectiveAccomplishmentForm.value)
);
const accompDurationDisplay = computed(() => {
  const raw = effectiveAccomplishmentForm.value.durationDays ?? effectiveDadForm.value.durationDays ?? 1;
  const str = String(raw).trim();
  if (!str) return '1 day';
  return /day/i.test(str) ? str : `${str} ${Number(str) === 1 ? 'day' : 'days'}`;
});
const accompPreparedSig = computed(() =>
  resolvePreparedBySignatory(
    effectiveAccomplishmentForm.value.preparedByName,
    effectiveAccomplishmentForm.value.preparedByTitle,
    props.activity?.proposedBy,
    props.activity?.orgId
  )
);
const accompReviewedSig = computed(() =>
  resolveReviewedBySignatory(
    effectiveAccomplishmentForm.value.reviewedByName,
    effectiveAccomplishmentForm.value.reviewedByTitle,
    props.activity?.adviserName,
    props.activity?.orgId
  )
);
const accompRecordedSig = computed(() =>
  resolveRecordedBySignatory(
    effectiveAccomplishmentForm.value.recordedByName,
    effectiveAccomplishmentForm.value.recordedByTitle
  )
);

const handleOpenDadPreview = () => {
  draftRefreshTick.value++;
  isDadDocumentModalOpen.value = true;
};

// Activity Accomplishment Document States & Handlers
const isAccomplishmentDocModalOpen = ref(false);

const handleOpenAccomplishmentPreview = () => {
  draftRefreshTick.value++;
  isAccomplishmentDocModalOpen.value = true;
};

// Document Review Action States
const isApproveModalOpen = ref(false);
const isDeferModalOpen = ref(false);
const isResubmitModalOpen = ref(false);
const deferReason = ref('');
const selectedDeferPreset = ref('');
const resubmitNotes = ref('');

const dynamicDeferReasons = getOptionLabelsByCategory('defer_reason');
const DEFAULT_DEFER_REASONS = [
  'Deferred for revision of the proposed budget and supporting itemized quotations.',
  'Deferred for schedule adjustment due to conflict with university examination schedule.',
  'Deferred for attachment of Campus Facilities Office venue reservation confirmation.',
  'Deferred for clarification and specific alignment of student learning indicators.'
];
const presetDeferReasons = computed(() =>
  dynamicDeferReasons.value.length > 0 ? dynamicDeferReasons.value : DEFAULT_DEFER_REASONS
);
const institutionEmailDomain = computed(() => getEmailDomain());

// Smart tab selection based on activity progress phase and module
watch(
  () => [props.activity, props.currentModule],
  () => {
    if (!props.activity) return;
    if (isApprovalModule.value) {
      if (props.activity.accomplishmentForm?.isCompleted || props.activity.status === 'Accomplishment Submitted') {
        activeTab.value = 'accomplishment';
      } else {
        activeTab.value = 'design';
      }
    } else {
      activeTab.value = 'timeline';
    }
  },
  { immediate: true }
);

const org = computed(() => {
  if (!props.activity) return null;
  return ORGANIZATIONS.find((o) => o.id === props.activity?.orgId);
});

const isActivityDeferred = (act?: Activity | null): boolean =>
  Boolean(
    act &&
    (act.workflowStatus === 'DEFERRED' || act.approvalStatus === 'Deferred' || act.status === 'Deferred')
  );

const handleSaveDesignForm = (form: ActivityDesignForm) => {
  if (!props.activity) return;
  const deferredForDadRevision =
    isActivityDeferred(props.activity) && !props.activity.accomplishmentForm?.isCompleted;
  if (props.activity.designForm?.isCompleted && !deferredForDadRevision) {
    emit(
      'showToast',
      'DAD Form Locked 🔒',
      'The Detailed Activity Design (DAD) form has already been submitted and cannot be edited.',
      'warning'
    );
    return;
  }

  // If revising a previously deferred DAD, save the updated form without overwriting the active deferred stage
  if (props.activity.designForm?.isCompleted && deferredForDadRevision) {
    const resolvedTitle = form.activityTitle?.trim() || props.activity.title;
    const revised: Activity = {
      ...props.activity,
      title: resolvedTitle,
      programActivity: form.activityTitle?.trim() || props.activity.programActivity || props.activity.title,
      designForm: {
        ...form,
        isCompleted: true,
        submittedDate: props.activity.designForm?.submittedDate || new Date().toISOString().split('T')[0],
        submittedBy: props.activity.designForm?.submittedBy || props.currentUser?.name || props.activity.proposedBy
      }
    };
    emit('updateActivity', revised);
    emit(
      'showToast',
      'DAD Revisions Saved',
      `Updated the Detailed Activity Design for "${resolvedTitle}". You may now click Resubmit when ready.`,
      'success'
    );
    return;
  }
  const isCol = isCollege.value;
  const nextStageLabel = 'Stage 2: Assigned Adviser Review';

  // Mark Stage 1 as completed, and advance Stage 2 to in_progress!
  const baseTimeline =
    props.activity.timeline && props.activity.timeline.length > 0
      ? props.activity.timeline
      : getWorkflowTimelineForOrg(props.activity.orgId, true);
  const updatedTimeline = baseTimeline.map((step) => {
    if (step.id === 1) {
      return { 
        ...step, 
        status: 'completed' as const, 
        updatedAt: step.updatedAt || new Date().toISOString().split('T')[0] 
      };
    }
    if (step.id === 2 && step.status !== 'completed') {
      return { 
        ...step, 
        status: 'in_progress' as const 
      };
    }
    return step;
  });

  const historyRecord: WorkflowHistoryRecord = {
    id: `HIST-${Date.now()}`,
    stageId: 1,
    stageName: isCol ? 'Stage 1: College Organization Submission' : 'Stage 1: Central Organization Submission',
    actorId: props.currentUser?.id || `usr-${props.activity.orgId.toLowerCase()}-org`,
    actorName: props.currentUser?.name || `${props.activity.orgId} Leadership`,
    actorRole: props.currentUser?.role || 'ROLE_ORGANIZATION',
    action: 'SUBMIT',
    remark: 'Detailed Activity Design (DAD) form submitted. Forwarded to Assigned Faculty Adviser for review.',
    timestamp: new Date().toISOString()
  };

  const resolvedTitle = form.activityTitle?.trim() || props.activity.title;
  const updated: Activity = {
    ...props.activity,
    title: resolvedTitle,
    programActivity: form.activityTitle?.trim() || props.activity.programActivity || props.activity.title,
    status: 'Pending', // NOW status becomes Pending Review!
    workflowStatus: 'IN_PROGRESS',
    approvalStatus: 'Pending Review',
    approvalStageIndex: 2,
    approvalStage: nextStageLabel,
    currentApproverRole: 'ROLE_ADVISER',
    timeline: updatedTimeline,
    workflowHistory: [...(props.activity.workflowHistory || []), historyRecord],
    designForm: {
      ...form,
      isCompleted: true,
      submittedDate: form.submittedDate || new Date().toISOString().split('T')[0],
      submittedBy: form.submittedBy || props.currentUser?.name || props.activity.proposedBy
    }
  };

  emit('updateActivity', updated);

  // Send real-time notification & external notice to Adviser
  notificationService.notifyActivitySubmission({
    activity: updated,
    submitter: props.currentUser
  });

  // Notify any tagged organizations so they can view this DAD
  if (updated.designForm?.taggedColleges?.length) {
    notificationService.notifyTaggedOrganizations({
      activity: updated,
      submitter: props.currentUser
    });
  }

  emit(
    'showToast',
    'Activity Design Submitted! 🚀',
    `"${props.activity.title}" Detailed Activity Design (DAD) filed successfully. Status is now Pending Review.`,
    'success'
  );
};

const handleSaveDesignDraft = (form: ActivityDesignForm) => {
  if (!props.activity) return;
  const deferredForDadRevision =
    isActivityDeferred(props.activity) && !props.activity.accomplishmentForm?.isCompleted;
  if (props.activity.designForm?.isCompleted && !deferredForDadRevision) {
    emit(
      'showToast',
      'DAD Form Locked 🔒',
      'The Detailed Activity Design (DAD) form has already been submitted and cannot be edited.',
      'warning'
    );
    return;
  }
  const updated: Activity = {
    ...props.activity,
    designForm: {
      ...form,
      isCompleted: props.activity.designForm?.isCompleted ?? false
    }
  };
  emit('updateActivity', updated);
  emit(
    'showToast',
    'DAD Draft Saved',
    `Saved draft progress for "${props.activity.title}" to database.`,
    'info'
  );
};

const handleOpenAccomplishmentForm = () => {
  if (!isDadApprovedByOvcsas.value) {
    emit(
      'showToast',
      'Accomplishment Report Locked 🔒',
      'Detailed Activity Design (DAD) must complete OVCSAS endorsement and approval before the organization can fill up the Accomplishment Report.',
      'warning'
    );
    return;
  }
  isAccomplishmentFormOpen.value = true;
};

const handleSaveAccomplishmentForm = (form: ActivityAccomplishmentForm) => {
  if (!props.activity) return;
  const deferredForAccompRevision = isActivityDeferred(props.activity);
  if (props.activity.accomplishmentForm?.isCompleted && !deferredForAccompRevision) {
    emit(
      'showToast',
      'Accomplishment Report Locked 🔒',
      'The Accomplishment Report has already been submitted and cannot be edited.',
      'warning'
    );
    return;
  }

  if (props.activity.accomplishmentForm?.isCompleted && deferredForAccompRevision) {
    const revised: Activity = {
      ...props.activity,
      accomplishmentForm: {
        ...form,
        isCompleted: true,
        submittedDate: props.activity.accomplishmentForm?.submittedDate || new Date().toISOString().split('T')[0],
        submittedBy: props.activity.accomplishmentForm?.submittedBy || props.currentUser?.name || props.activity.proposedBy
      }
    };
    emit('updateActivity', revised);
    emit(
      'showToast',
      'Accomplishment Revisions Saved',
      `Updated the Accomplishment Report for "${props.activity.title}". You may now click Resubmit when ready.`,
      'success'
    );
    return;
  }
  const isCol = isCollege.value;
  const accompStepId = isCol ? 6 : 5;
  const finalAdviserStepId = isCol ? 7 : 6;

  // Mark all steps up to and including Accomplishment Report Submission (1 to 5 for non-college, 1 to 6 for college) as completed!
  // Mark the Adviser Sign-Off step (6 for non-college, 7 for college) as in_progress!
  const currentTimeline = props.activity.timeline || [];
  const updatedTimeline = currentTimeline.map((step) => {
    if (step.id <= accompStepId) {
      return { 
        ...step, 
        status: 'completed' as const, 
        updatedAt: step.updatedAt || new Date().toISOString().split('T')[0] 
      };
    }
    if (step.id === finalAdviserStepId) {
      return { 
        ...step, 
        status: 'in_progress' as const 
      };
    }
    return step;
  });

  const nextStageLabel = isCol
    ? 'Stage 7: Adviser Accomplishment Review & Final Sign-Off'
    : 'Stage 6: Adviser Accomplishment Review & Final Sign-Off';

  const historyRecord = {
    id: `HIST-${Date.now()}`,
    stageId: accompStepId,
    stageName: isCol ? 'Stage 6: Accomplishment Report Submission' : 'Stage 5: Accomplishment Report Submission',
    actorId: props.currentUser?.id || `usr-${props.activity.orgId.toLowerCase()}-org`,
    actorName: props.currentUser?.name || `${props.activity.orgId} Leadership`,
    actorRole: props.currentUser?.role || 'ROLE_ORGANIZATION',
    action: 'SUBMIT' as const,
    remark: 'Accomplishment report, photo proofs, and financial liquidation submitted to Adviser for final sign-off.',
    timestamp: new Date().toISOString()
  };

  const updated: Activity = {
    ...props.activity,
    status: 'Pending',
    workflowStatus: 'IN_PROGRESS',
    approvalStatus: 'Pending Review',
    approvalStageIndex: finalAdviserStepId,
    approvalStage: nextStageLabel,
    currentApproverRole: 'ROLE_ADVISER',
    deferReason: undefined,
    deferredRemarks: undefined,
    deferredBy: undefined,
    deferredAt: undefined,
    timeline: updatedTimeline,
    workflowHistory: [...(props.activity.workflowHistory || []), historyRecord],
    accomplishmentForm: {
      ...form,
      isCompleted: true,
      submittedDate: form.submittedDate || new Date().toISOString().split('T')[0],
      submittedBy: form.submittedBy || props.currentUser?.name || props.activity.proposedBy
    }
  };

  emit('updateActivity', updated);

  // Send real-time notification & automated email to Adviser for final liquidation sign-off
  if (props.currentUser) {
    notificationService.notifyAccomplishmentSubmission({
      activity: updated,
      submitter: props.currentUser,
      stageId: finalAdviserStepId
    });
  }

  emit(
    'showToast',
    'Accomplishment Report Submitted! 📄',
    `Accomplishment report filed by ${props.activity.orgId}. Forwarded to Adviser for final sign-off (Stage ${finalAdviserStepId}).`,
    'success'
  );
};

const handleSaveAccomplishmentDraft = (form: ActivityAccomplishmentForm) => {
  if (!props.activity) return;
  if (props.activity.accomplishmentForm?.isCompleted) {
    emit(
      'showToast',
      'Accomplishment Report Locked 🔒',
      'The Accomplishment Report has already been submitted and cannot be edited.',
      'warning'
    );
    return;
  }
  const updated: Activity = {
    ...props.activity,
    accomplishmentForm: {
      ...form,
      isCompleted: props.activity.accomplishmentForm?.isCompleted ?? false
    }
  };
  emit('updateActivity', updated);
  emit(
    'showToast',
    'Accomplishment Draft Saved',
    `Saved draft progress for "${props.activity.title}" to database.`,
    'info'
  );
};

const handleAdvanceStep = async (stepId: number) => {
  if (!props.activity || isAdvancingStep.value) return;

  if (!props.activity.designForm?.isCompleted) {
    emit(
      'showToast',
      'DAD Form Required ⚠️',
      'This activity cannot be approved until the Detailed Activity Design (DAD) form has been filled out and submitted.',
      'warning'
    );
    return;
  }

  const perm = evaluateStepPermission(props.currentUser, props.activity, stepId);
  if (!perm.canApprove) {
    emit('showToast', 'Approval Restricted', perm.reason, 'warning');
    return;
  }

  // Attempt backend API call (Spring Boot style service)
  if (props.currentUser) {
    isAdvancingStep.value = true;
    try {
      const apiResult = await runWithActionLoading(
        {
          title: stepId >= maxStages.value ? 'Approving Final Report...' : 'Approving & Advancing Stage...',
          itemName: props.activity.title,
          message: 'Recording approval decision and updating workflow timeline. Please wait...',
          tone: 'emerald'
        },
        () => apiService.advanceWorkflowStep(props.activity!, props.currentUser!, stepId)
      );
      if (apiResult.success && apiResult.activity) {
        emit('updateActivity', apiResult.activity, true);

        // CRITICAL FIX: Send automated email & notification to Organization and Next Approver!
        const isFinal = stepId >= maxStages.value;
        const nextStepNum = stepId + 1;
        const currentApprovedStepTitle = apiResult.activity.timeline?.find((s: any) => s.id === stepId)?.title || `Stage ${stepId}`;

        notificationService.sendApprovalNotificationAndEmail({
          activity: apiResult.activity,
          approver: props.currentUser,
          stageName: isFinal ? 'Final Accomplishment Approval & Sign-Off' : currentApprovedStepTitle,
          isFinal,
          remarks: `Approved and endorsed at Stage ${stepId}.`
        });

        emit(
          'showToast',
          isFinal ? 'Accomplishment Report Approved! 🎉' : `Advanced to Stage ${nextStepNum}`,
          apiResult.message,
          'success'
        );
        return;
      } else if (apiResult.message && !apiResult.message.includes('Network error')) {
        emit('showToast', 'Stage Advance Denied ⚠️', apiResult.message || 'Unauthorized or invalid workflow step.', 'warning');
        return;
      }
    } finally {
      isAdvancingStep.value = false;
    }
  }

  const currentTimeline = props.activity.timeline || [];
  const updatedTimeline = currentTimeline.map((step) => {
    if (step.id === stepId) {
      return { ...step, status: 'completed' as const, updatedAt: new Date().toISOString().split('T')[0] };
    }
    if (step.id === stepId + 1) {
      return { ...step, status: 'in_progress' as const };
    }
    return step;
  });

  const isFinalStage = stepId >= maxStages.value;
  const isOvcsasStage = stepId === (isCollege.value ? 5 : 4);
  const isAccomplishmentStage = stepId === (isCollege.value ? 6 : 5);
  let nextStageLabel = '';

  if (isCollege.value) {
    const collegeStages = [
      'Stage 1: College Organization Submission',
      'Stage 2: Assigned Adviser Review',
      'Stage 3: Assigned College Dean Endorsement',
      'Stage 4: OSD Approval',
      'Stage 5: OVCSAS Final Approval / Endorsement',
      'Stage 6: Accomplishment Report Submission',
      'Stage 7: Adviser Accomplishment Approval'
    ];
    nextStageLabel = isFinalStage ? 'Approved / Completed' : (collegeStages[stepId] || `Stage ${stepId + 1}`);
  } else {
    const nonCollegeStages = [
      'Stage 1: Organization Submission',
      'Stage 2: Assigned Adviser Review',
      'Stage 3: OSD Approval',
      'Stage 4: OVCSAS Final Approval / Endorsement',
      'Stage 5: Accomplishment Report Submission',
      'Stage 6: Adviser Accomplishment Approval'
    ];
    nextStageLabel = isFinalStage ? 'Approved / Completed' : (nonCollegeStages[stepId] || `Stage ${stepId + 1}`);
  }

  const nextStepIndex = isFinalStage ? maxStages.value : stepId + 1;
  const nextStepObj = updatedTimeline.find((s) => s.id === nextStepIndex);

  const updated: Activity = {
    ...props.activity,
    status: isFinalStage ? 'Approved' : 'Pending',
    workflowStatus: isFinalStage ? 'COMPLETED' : 'IN_PROGRESS',
    approvalStatus: isFinalStage ? 'Fully Approved' : 'Approved at Current Stage',
    approvalStageIndex: nextStepIndex,
    approvalStage: nextStageLabel,
    currentApproverRole: nextStepObj?.role,
    timeline: updatedTimeline,
    approvalDecisions: [
      ...(props.activity.approvalDecisions || []),
      {
        id: `dec-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        activityId: props.activity.id,
        approverId: props.currentUser?.id || 'usr-approver',
        approverName: props.currentUser?.name || 'Reviewer',
        approverRole: props.currentUser?.role || 'ROLE_APPROVER',
        stageName: updatedTimeline.find((s) => s.id === stepId)?.title || `Stage ${stepId}`,
        decision: 'APPROVE',
        remarks: isFinalStage ? 'Final accomplishment approved.' : `Approved at Stage ${stepId}.`,
        timestamp: new Date().toISOString(),
        versionReviewed: props.activity.version || 1
      }
    ],
    accomplishmentForm: isFinalStage 
      ? { ...(props.activity.accomplishmentForm || {}), isCompleted: true }
      : props.activity.accomplishmentForm
  };

  emit('updateActivity', updated);

  // Send real-time notification & official email to activity organization
  if (props.currentUser) {
    const currentApprovedTitle = updated.timeline?.find((s: any) => s.id === stepId)?.title || `Stage ${stepId}`;
    notificationService.sendApprovalNotificationAndEmail({
      activity: updated,
      approver: props.currentUser,
      stageName: isFinalStage ? 'Final Accomplishment Approval & Sign-Off' : currentApprovedTitle,
      isFinal: isFinalStage,
      remarks: isFinalStage 
        ? 'All workflow stages verified and approved with institutional clearance.' 
        : `Approved and endorsed at Stage ${stepId}.`
    });
  }

  emit(
    'showToast',
    isFinalStage 
      ? 'Accomplishment Report Approved! 🎉' 
      : isOvcsasStage 
      ? 'OVCSAS Final Approval Granted! 🏛️' 
      : isAccomplishmentStage 
      ? 'Accomplishment Report Submitted! 📄'
      : `Advanced to ${nextStageLabel}`,
    isFinalStage
      ? `All workflow stages completed. Accomplishment report finalized in Financial Management data.`
      : isOvcsasStage
      ? `OVCSAS approval granted! Forwarded to Organization to file Accomplishment Report.`
      : isAccomplishmentStage
      ? `Report filed and forwarded to Adviser for final sign-off.`
      : `"${props.activity.title}" was updated to ${nextStageLabel}.`,
    'success'
  );
};

const handleDeferActivity = async (payload: { reason: string; stageId: number }) => {
  if (!props.activity || !props.currentUser || isAdvancingStep.value) return;
  const reason = payload.reason.trim();
  if (!reason) {
    emit('showToast', 'Deferral Remark Required', 'Please provide the reason for deferring this activity.', 'warning');
    return;
  }

  isAdvancingStep.value = true;
  try {
    const apiResult = await runWithActionLoading(
      {
        title: 'Deferring Activity...',
        itemName: props.activity.title,
        message: 'Returning activity for revision and dispatching notification. Please wait...',
        tone: 'amber'
      },
      () => apiService.deferActivity(props.activity!, props.currentUser!, reason, payload.stageId)
    );
    if (!apiResult.success || !apiResult.activity) {
      emit('showToast', 'Deferral Rejected ⚠️', apiResult.message || 'Unauthorized or invalid stage for deferral.', 'warning');
      return;
    }

    const updatedActivity = apiResult.activity;
    emit('updateActivity', updatedActivity, true);

    // Send real-time notification & external Gmail to the organization
    notificationService.notifyActivityDeferral({
      activity: updatedActivity,
      actor: props.currentUser,
      reason,
      stageId: payload.stageId
    });

    emit(
      'showToast',
      'Activity Deferred for Revision ⚠️',
      `"${props.activity.title}" returned to organization: "${reason}". Real-time notice & Gmail dispatched.`,
      'info'
    );
  } finally {
    isAdvancingStep.value = false;
  }
};

const handleResubmitActivity = async (notes?: string) => {
  if (!props.activity || !props.currentUser || isAdvancingStep.value) return;
  if (!props.activity.designForm?.isCompleted) {
    emit(
      'showToast',
      'DAD Form Required ⚠️',
      'Please fill out and submit the Detailed Activity Design (DAD) form first.',
      'warning'
    );
    return;
  }

  isAdvancingStep.value = true;
  try {
    const apiResult = await runWithActionLoading(
      {
        title: 'Resubmitting Activity...',
        itemName: props.activity.title,
        message: 'Submitting updated proposal back to the approval workflow. Please wait...',
        tone: 'blue'
      },
      () => apiService.resubmitActivity(props.activity!, props.currentUser!, notes)
    );
    if (!apiResult.success || !apiResult.activity) {
      emit('showToast', 'Resubmission Rejected ⚠️', apiResult.message || 'Unauthorized or invalid state for resubmission.', 'warning');
      return;
    }

    const updated: Activity = apiResult.activity;
    emit('updateActivity', updated, true);

    // Real-time notification & external Gmail to Adviser
    notificationService.notifyActivitySubmission({
      activity: updated,
      submitter: props.currentUser
    });

    emit(
      'showToast',
      'Activity Resubmitted to Workflow 🚀',
      `"${props.activity.title}" resubmitted for adviser evaluation. Real-time notice & Gmail dispatched.`,
      'success'
    );
  } finally {
    isAdvancingStep.value = false;
  }
};

// Quick action handlers for Design and Accomplishment tabs
const handleDirectApprove = () => {
  if (!props.activity) return;
  const currentTimeline = props.activity.timeline || [];
  const inProgressStep = currentTimeline.find(s => s.status === 'in_progress');
  const currentStepId = inProgressStep ? inProgressStep.id : 1;
  handleAdvanceStep(currentStepId);
};

const handleConfirmApprove = () => {
  isApproveModalOpen.value = false;
  handleDirectApprove();
};

const openDeferModalFromTab = () => {
  deferReason.value = '';
  selectedDeferPreset.value = '';
  isDeferModalOpen.value = true;
};

const handleConfirmDeferFromModal = () => {
  const reason = deferReason.value.trim() || selectedDeferPreset.value.trim();
  if (!reason) return;
  const currentTimeline = props.activity?.timeline || [];
  const inProgressStep = currentTimeline.find(s => s.status === 'in_progress');
  const stageId = inProgressStep ? inProgressStep.id : 1;

  isDeferModalOpen.value = false;
  handleDeferActivity({ reason, stageId });
};
</script>

<template>
  <div v-if="activity">
    <!-- Minimized Floating Widget at bottom right -->
    <div
      v-if="isMinimized"
      class="fixed bottom-4 right-4 z-50 bg-slate-900 text-white rounded-2xl shadow-2xl p-3.5 border border-slate-700/80 flex items-center gap-3.5 max-w-sm w-full animate-in fade-in slide-in-from-bottom-4 duration-200"
    >
      <div class="w-9 h-9 rounded-xl bg-teal-600/20 text-teal-400 border border-teal-500/30 flex items-center justify-center shrink-0">
        <GitCommit class="w-4 h-4" />
      </div>

      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2">
          <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-teal-500/20 text-teal-300">
            {{ activity.office || activity.orgId }}
          </span>
          <span class="text-[10px] text-slate-400 truncate">{{ activity.id }}</span>
        </div>
        <p class="text-xs font-bold text-white truncate mt-0.5">
          {{ activity.programActivity || activity.title }}
        </p>
      </div>

      <div class="flex items-center gap-1 shrink-0">
        <button
          @click="isMinimized = false"
          title="Restore Modal"
          class="p-1.5 hover:bg-slate-800 text-slate-300 hover:text-white rounded-lg transition-colors cursor-pointer"
        >
          <Maximize2 class="w-4 h-4" />
        </button>
        <button
          @click="emit('close')"
          title="Close Modal"
          class="p-1.5 hover:bg-slate-800 text-slate-400 hover:text-red-400 rounded-lg transition-colors cursor-pointer"
        >
          <X class="w-4 h-4" />
        </button>
      </div>
    </div>

    <!-- Full Modal Container -->
    <div
      v-else
      class="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto"
    >
      <div class="bg-white rounded-2xl max-w-4xl w-full p-4 sm:p-6 shadow-2xl border border-slate-200 my-4 animate-in fade-in zoom-in-95 duration-200">
        
        <!-- Header -->
        <div class="flex flex-col sm:flex-row sm:items-start justify-between pb-3.5 border-b border-slate-100 gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2 mb-1 flex-wrap">
              <OrgBadge :org-id="activity.office || activity.orgId" size="md" />
              <span class="text-xs text-slate-500 font-medium">
                {{ org?.name }}
              </span>
              <span class="text-xs text-slate-300">•</span>
              <span class="text-xs text-slate-400">
                {{ activity.id }}
              </span>
              <span class="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                {{ activity.fiscalYear || 'Fiscal Year 2026' }}
              </span>
              <span
                class="text-xs font-bold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 shadow-2xs"
                :class="isApproved
                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                  : isDeferred
                  ? 'bg-rose-100 text-rose-900 border border-rose-300'
                  : isDraft
                  ? 'bg-slate-100 text-slate-700 border border-slate-300'
                  : (activity.status === 'Under Review' || activity.status === 'IN_REVIEW')
                  ? 'bg-blue-100 text-blue-900 border border-blue-300'
                  : 'bg-amber-100 text-amber-900 border border-amber-300'"
              >
                <CheckCircle2 v-if="isApproved" class="w-3 h-3 text-emerald-600" />
                <RotateCcw v-else-if="isDeferred" class="w-3 h-3 text-rose-600" />
                <FileEdit v-else-if="isDraft" class="w-3 h-3 text-slate-500" />
                <Eye v-else-if="activity.status === 'Under Review' || activity.status === 'IN_REVIEW'" class="w-3 h-3 text-blue-600" />
                <Clock v-else class="w-3 h-3 text-amber-600" />
                <span>{{ isApproved ? 'Approved' : isDeferred ? 'Deferred for Revision' : isDraft ? 'Draft (DAD Required)' : (activity.status === 'Under Review' || activity.status === 'IN_REVIEW') ? 'Under Review' : 'Pending Review' }}</span>
              </span>
            </div>
            <h3 class="text-base sm:text-lg font-bold text-slate-900 leading-snug">
              {{ activity.programActivity || activity.title }}
            </h3>
          </div>

          <div class="flex items-center gap-1 shrink-0 self-start sm:self-auto">
            <button
              @click="isMinimized = true"
              title="Minimize Modal"
              class="text-slate-400 hover:text-slate-700 p-2 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <Minimize2 class="w-4 h-4" />
            </button>
            <button
              @click="emit('close')"
              title="Close Modal"
              class="text-slate-400 hover:text-slate-700 p-2 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <X class="w-5 h-5" />
            </button>
          </div>
        </div>

        <!-- Navigation Tabs -->
        <div class="flex items-center gap-1.5 pt-3 overflow-x-auto border-b border-slate-100 no-scrollbar">
          <!-- Workflow Timeline: Available for all users -->
          <button
            @click="activeTab = 'timeline'"
            class="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-t-xl transition-all border-b-2 cursor-pointer shrink-0"
            :class="activeTab === 'timeline'
              ? 'border-blue-600 text-blue-700 bg-blue-50/50 font-bold'
              : 'border-transparent text-slate-500 hover:text-slate-900 hover:bg-slate-50'"
          >
            <GitCommit class="w-3.5 h-3.5" />
            <span>Workflow Timeline</span>
          </button>

          <button
            @click="activeTab = 'design'"
            class="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-t-xl transition-all border-b-2 cursor-pointer shrink-0"
            :class="activeTab === 'design'
              ? 'border-blue-600 text-blue-700 bg-blue-50/50 font-bold'
              : 'border-transparent text-slate-500 hover:text-slate-900 hover:bg-slate-50'"
          >
            <FileText class="w-3.5 h-3.5" />
            <span>Detailed Activity Design</span>
            <span
              class="text-[10px] px-1.5 py-0.2 rounded-full font-bold"
              :class="activity.designForm?.isCompleted ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-600'"
            >
              {{ activity.designForm?.isCompleted ? 'Submitted' : 'Draft' }}
            </span>
          </button>

          <button
            @click="activeTab = 'accomplishment'"
            class="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-t-xl transition-all border-b-2 cursor-pointer shrink-0"
            :class="activeTab === 'accomplishment'
              ? 'border-blue-600 text-blue-700 bg-blue-50/50 font-bold'
              : 'border-transparent text-slate-500 hover:text-slate-900 hover:bg-slate-50'"
          >
            <Lock v-if="!isDadApprovedByOvcsas" class="w-3.5 h-3.5 text-amber-600" />
            <Award v-else class="w-3.5 h-3.5" />
            <span>Accomplishment Report</span>
            <span
              class="text-[10px] px-1.5 py-0.2 rounded-full font-bold"
              :class="activity.accomplishmentForm?.isCompleted 
                ? 'bg-emerald-100 text-emerald-800' 
                : !isDadApprovedByOvcsas 
                ? 'bg-amber-100 text-amber-900' 
                : 'bg-slate-100 text-slate-500'"
            >
              {{ activity.accomplishmentForm?.isCompleted ? 'Filed' : !isDadApprovedByOvcsas ? 'Locked' : 'Pending' }}
            </span>
          </button>
        </div>

        <!-- Content Body -->
        <div class="mt-3.5 space-y-3.5 text-xs max-h-[62vh] overflow-y-auto pr-1">
          
          <!-- TAB 0: WORKFLOW TIMELINE -->
          <div v-if="activeTab === 'timeline'" class="space-y-4">
            <!-- Status Banner -->
            <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between">
              <div class="flex items-center gap-3">
                <span
                  class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold"
                  :class="isApproved
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-300'
                    : isDeferred
                    ? 'bg-rose-50 text-rose-800 border border-rose-300'
                    : isDraft
                    ? 'bg-slate-100 text-slate-700 border border-slate-300'
                    : (activity.status === 'Under Review' || activity.status === 'IN_REVIEW')
                    ? 'bg-blue-50 text-blue-800 border border-blue-300'
                    : 'bg-amber-50 text-amber-800 border border-amber-300'"
                >
                  <CheckCircle2 v-if="isApproved" class="w-4 h-4 text-emerald-600" />
                  <RotateCcw v-else-if="isDeferred" class="w-4 h-4 text-rose-600" />
                  <FileEdit v-else-if="isDraft" class="w-4 h-4 text-slate-500" />
                  <Eye v-else-if="activity.status === 'Under Review' || activity.status === 'IN_REVIEW'" class="w-4 h-4 text-blue-600" />
                  <Clock v-else class="w-4 h-4 text-amber-600" />
                  <span>
                    Status: {{ 
                      isApproved 
                        ? 'APPROVED' 
                        : isDeferred 
                        ? 'DEFERRED FOR REVISION' 
                        : isDraft
                        ? 'DRAFT (DAD REQUIRED)'
                        : (activity.status === 'Under Review' || activity.status === 'IN_REVIEW')
                        ? 'UNDER REVIEW'
                        : 'PENDING APPROVAL'
                    }}
                  </span>
                </span>

                <span class="text-slate-500 hidden sm:inline">
                  Workflow: <strong class="text-slate-800">{{ isCollege ? 'College Workflow (7 Stages)' : 'Central Workflow (6 Stages)' }}</strong>
                </span>
              </div>

              <!-- Top Action for Organization Users when Deferred -->
              <div class="flex items-center gap-2">
                <button
                  v-if="isDeferred && isOrgUser"
                  @click="handleResubmitActivity()"
                  class="px-3.5 py-1.5 bg-rose-700 hover:bg-rose-800 text-white font-extrabold rounded-xl text-xs transition-all shadow-xs cursor-pointer active:scale-95 flex items-center gap-1.5"
                >
                  <RotateCcw class="w-3.5 h-3.5" />
                  <span>RESUBMIT ACTIVITY</span>
                </button>
              </div>
            </div>

            <!-- Dynamic Approval Timeline -->
            <ActivityApprovalTimeline
              :activity="activity"
              :current-user="currentUser"
              :user-accounts="userAccounts"
              @openDesignForm="isDesignFormOpen = true"
              @openAccomplishmentForm="handleOpenAccomplishmentForm"
              @advanceStep="handleAdvanceStep"
              @deferActivity="handleDeferActivity"
              @resubmitActivity="handleResubmitActivity"
              @switchUser="(user) => emit('switchUser', user)"
            />
          </div>

          <!-- TAB 1: DETAILED ACTIVITY DESIGN FORM DETAILS -->
          <div v-else-if="activeTab === 'design'" class="space-y-4">
            <!-- Header for Detailed Activity Design Form -->
            <div class="flex items-center justify-between bg-slate-50/80 p-3 rounded-xl border border-slate-200/80">
              <div class="flex items-center gap-2">
                <span class="text-xs font-bold text-slate-800">Detailed Activity Design Form</span>
                <span
                  class="text-[10px] font-bold px-2 py-0.5 rounded-full inline-flex items-center gap-1"
                  :class="activity.designForm?.isCompleted ? 'bg-blue-100 text-blue-800 border border-blue-300' : 'bg-slate-200 text-slate-600'"
                >
                  <Lock v-if="activity.designForm?.isCompleted" class="w-2.5 h-2.5" />
                  <span>{{ activity.designForm?.isCompleted ? 'Submitted & Locked' : 'Draft / Unsubmitted' }}</span>
                </span>
              </div>
              <div class="flex items-center gap-2 flex-wrap">
                <button
                  v-if="canEditDadForm"
                  type="button"
                  @click="isDesignFormOpen = true"
                  class="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs active:scale-95"
                  title="Fill out and submit the Detailed Activity Design Form"
                >
                  <FileEdit class="w-3.5 h-3.5 text-white" />
                  <span>Fill Out DAD Form</span>
                </button>
                <button
                  v-else-if="activity.designForm?.isCompleted"
                  type="button"
                  @click="isDesignFormOpen = true"
                  class="px-3 py-1.5 bg-slate-700 hover:bg-slate-800 text-white font-bold text-xs rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs active:scale-95"
                  title="View submitted Detailed Activity Design Form (Read-Only)"
                >
                  <Lock class="w-3.5 h-3.5 text-white" />
                  <span>View Submitted Form</span>
                </button>
                <!-- Official Document Preview -->
                <button
                  type="button"
                  @click="handleOpenDadPreview"
                  class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs active:scale-95"
                  title="Preview official printable document"
                >
                  <Eye class="w-3.5 h-3.5 text-white" />
                  <span>Preview</span>
                </button>
              </div>
            </div>

            <!-- Top Administrative Specifications Card (2-column grid matching reference design) -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs">
              <div class="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-4 text-xs">
                
                <!-- Left Column -->
                <div class="space-y-3.5">
                  <!-- 1. Activity Title -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <Heart class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Activity Title</span>
                      <span class="font-bold text-slate-900 leading-snug">{{ effectiveDadForm.activityTitle || (effectiveDadForm as any)?.title || activity.programActivity || activity.title }}</span>
                    </div>
                  </div>

                  <!-- 2. Control Number -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <FileText class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Control Number</span>
                      <span class="font-bold text-slate-800">{{ dadControlNo }}</span>
                    </div>
                  </div>

                  <!-- 3. Office Code -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <LayoutGrid class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Office Code</span>
                      <span class="font-bold text-slate-800">{{ effectiveDadForm.officeCode || `OVCSAS-OSIPS-OSD-OSW-${activity.orgId || 'SSC'}` }}</span>
                    </div>
                  </div>

                  <!-- 4. Unit/College -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <Building2 class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Unit/College</span>
                      <span class="font-bold text-slate-800">{{ effectiveDadForm.unitCollege || activity.orgId || org?.name || '—' }}</span>
                    </div>
                  </div>

                  <!-- 5. Department -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <Building2 class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Department</span>
                      <span class="font-semibold text-slate-700">{{ effectiveDadForm.department || activity.office || (isCollege ? `${resolveDadOrgAcronym(activity)} Student Organizations` : 'Student Organizations & Services') }}</span>
                    </div>
                  </div>

                  <!-- 6. Result Code / OPCR / IPCR Code -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <LayoutGrid class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Result Code/OPCR/IPCR Code</span>
                      <span class="font-semibold text-slate-800">{{ effectiveDadForm.resultCode || (hasActiveDadData ? '—' : (activity.strategicObjectives || 'OPCR-2027')) }}</span>
                    </div>
                  </div>

                  <!-- 7. Date of Implementation -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <Calendar class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Date of Implementation</span>
                      <span class="font-semibold text-slate-800">{{ effectiveDadForm.dateImplementation || activity.startDate || '—' }}</span>
                    </div>
                  </div>
                </div>

                <!-- Right Column -->
                <div class="space-y-3.5">
                  <!-- 1. Date Prepared -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <Calendar class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Date Prepared</span>
                      <span class="font-semibold text-slate-800">{{ effectiveDadForm.datePrepared || activity.submittedDate || '—' }}</span>
                    </div>
                  </div>

                  <!-- 2. Venue -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <MapPin class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Venue</span>
                      <span class="font-semibold text-slate-800">{{ effectiveDadForm.venue || activity.venue || '—' }}</span>
                    </div>
                  </div>

                  <!-- 3. Proposed Budget -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <Coins class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Proposed Budget</span>
                      <span class="font-bold text-slate-900 text-sm">₱{{ dadBudgetTotal.toLocaleString() }}</span>
                    </div>
                  </div>

                  <!-- 4. Budget Source -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <Folder class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Budget Source</span>
                      <span class="font-semibold text-slate-800 leading-snug block max-w-xs">{{ effectiveDadForm.budgetSource || activity.fundSource || '—' }}</span>
                    </div>
                  </div>

                  <!-- 5. Included in the Plan & Year -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <CheckSquare class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">{{ dadPoeLine.label }}</span>
                      <div class="flex items-center gap-4 mt-0.5 font-semibold text-slate-800">
                        <span class="flex items-center gap-1.5">
                          <span class="w-3.5 h-3.5 rounded border border-slate-300 flex items-center justify-center text-[10px]" :class="dadPoeLine.isYes ? 'bg-teal-600 text-white border-teal-600 font-bold' : ''">
                            <span v-if="dadPoeLine.isYes">✓</span>
                          </span>
                          <span>Yes</span>
                        </span>
                        <span class="flex items-center gap-1.5">
                          <span class="w-3.5 h-3.5 rounded border border-slate-300 flex items-center justify-center text-[10px]" :class="dadPoeLine.isNo ? 'bg-teal-600 text-white border-teal-600 font-bold' : ''">
                            <span v-if="dadPoeLine.isNo">✓</span>
                          </span>
                          <span>No</span>
                        </span>
                      </div>
                    </div>
                  </div>

                  <!-- 6. Email Address -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <Mail class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Email Address</span>
                      <span class="font-semibold text-slate-800">{{ effectiveDadForm.emailAddress || (hasActiveDadData ? '—' : `${(activity.orgId || 'ssc').toLowerCase()}@${institutionEmailDomain}, osd@${institutionEmailDomain}`) }}</span>
                    </div>
                  </div>

                  <!-- 7. Duration (in days) -->
                  <div class="flex items-start gap-3">
                    <div class="w-8 h-8 rounded-lg bg-pink-50 text-pink-600 border border-pink-200/60 flex items-center justify-center shrink-0 mt-0.5">
                      <Clock class="w-4 h-4" />
                    </div>
                    <div>
                      <span class="text-slate-400 block text-[10px] font-semibold">Duration (in days)</span>
                      <span class="font-semibold text-slate-800">{{ dadDurationDisplay }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <!-- A. Rationale -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-2">
              <h4 class="text-sm font-bold text-slate-900">A. Rationale</h4>
              <p class="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                {{ effectiveDadForm.rationale || activity.description || 'None specified' }}
              </p>
            </div>

            <!-- B. Objectives -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-2.5">
              <h4 class="text-sm font-bold text-slate-900">B. Objectives</h4>
              <div v-if="dadObjectivesDisplay.length" class="space-y-2">
                <div
                  v-for="(obj, i) in dadObjectivesDisplay"
                  :key="i"
                  class="flex items-start gap-2 text-xs text-slate-700"
                >
                  <CheckCircle2 class="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                  <span class="leading-relaxed">{{ obj }}</span>
                </div>
              </div>
              <p v-else class="text-xs text-slate-500 italic">None specified</p>
            </div>

            <!-- C. Expected Output -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-2.5">
              <h4 class="text-sm font-bold text-slate-900">C. Expected Output</h4>
              <div v-if="dadOutputsDisplay.length" class="space-y-2">
                <div
                  v-for="(out, i) in dadOutputsDisplay"
                  :key="i"
                  class="flex items-start gap-2 text-xs text-slate-700"
                >
                  <CheckCircle2 class="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                  <span class="leading-relaxed">{{ out }}</span>
                </div>
              </div>
              <p v-else class="text-xs text-slate-500 italic">None specified</p>
            </div>

            <!-- D. Detail of Activities & Participants -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <h4 class="text-sm font-bold text-slate-900">D. Detail of Activities</h4>
                <div v-if="effectiveDadForm.programOfActivitiesTitle || effectiveDadForm.programOfActivitiesDate" class="text-[11px] text-slate-600 font-semibold">
                  <span>Program of Activities: </span>
                  <strong class="text-slate-800">{{ effectiveDadForm.programOfActivitiesTitle || 'Day 1' }}</strong>
                  <span v-if="effectiveDadForm.programOfActivitiesDate"> ({{ effectiveDadForm.programOfActivitiesDate }})</span>
                </div>
              </div>
              <div v-if="effectiveDadForm.scheduleItems?.length" class="overflow-x-auto">
                <table class="w-full text-left text-xs">
                  <thead class="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
                    <tr>
                      <th class="p-2.5">Date & Time</th>
                      <th class="p-2.5">Activity</th>
                      <th class="p-2.5">Person In-Charge</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-100">
                    <tr v-for="(sch, i) in effectiveDadForm.scheduleItems" :key="i">
                      <td class="p-2.5 font-medium text-slate-800">{{ sch.dateTime }}</td>
                      <td class="p-2.5 font-semibold text-slate-900">{{ sch.activity }}</td>
                      <td class="p-2.5 text-slate-600">{{ sch.personInCharge }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p v-else class="text-xs text-slate-500 italic">
                No schedule items added.
              </p>

              <div class="pt-2 border-t border-slate-100 space-y-1.5">
                <h5 class="text-xs font-bold text-slate-800 uppercase">Participants</h5>
                <p class="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                  {{ effectiveDadForm.participantsText || (effectiveDadForm.participants?.length ? effectiveDadForm.participants.map(p => (typeof p === 'string' ? p : `${p.name} (${p.position})`)).join(', ') : 'None specified') }}
                </p>
              </div>
            </div>

            <!-- E. Budgetary Requirements -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-3">
              <div class="flex items-center justify-between gap-2">
                <h4 class="text-sm font-bold text-slate-900">E. Budgetary Requirements</h4>
                <span class="text-xs font-bold text-teal-700">Total: ₱{{ dadBudgetTotal.toLocaleString() }}</span>
              </div>
              <div v-if="effectiveDadForm.budgetaryRequirements?.length" class="overflow-x-auto">
                <table class="w-full text-left text-xs">
                  <thead class="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
                    <tr>
                      <th class="p-2.5">Item</th>
                      <th class="p-2.5">Particulars</th>
                      <th class="p-2.5">Budget Source</th>
                      <th class="p-2.5 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-100">
                    <tr v-for="(b, i) in effectiveDadForm.budgetaryRequirements" :key="i">
                      <td class="p-2.5 font-semibold text-slate-900">{{ b.item }}</td>
                      <td class="p-2.5 text-slate-600">{{ b.particulars }}</td>
                      <td class="p-2.5 text-slate-500">{{ b.budgetSource || '—' }}</td>
                      <td class="p-2.5 text-right font-bold text-teal-700">₱{{ Number(b.amount || 0).toLocaleString() }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p v-else class="text-xs text-slate-500 italic">No itemized budgetary requirements listed.</p>
            </div>

            <!-- F. Type of Activity, Venues & Campus Facilities -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4">
              <h4 class="text-sm font-bold text-slate-900">F. Type of Activity</h4>
              <div class="flex items-center gap-3">
                <span class="px-3 py-1 rounded-full text-xs font-bold bg-teal-50 text-teal-800 border border-teal-200">
                  {{ effectiveDadForm.activityType || 'In-Campus' }}
                </span>
                <span class="text-xs text-slate-600">Venue: <strong>{{ effectiveDadForm.venue || activity.venue || '—' }}</strong></span>
              </div>

              <div v-if="(effectiveDadForm.activityType || '').trim().toLowerCase() === 'off-campus'" class="p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-600 text-xs italic">
                Off-Campus Activity — Campus venue reservations and facilities requisitions are not applicable.
              </div>

              <template v-else>
                <div class="space-y-2 pt-1">
                  <h5 class="text-xs font-bold text-slate-800">Venue/s</h5>
                  <div v-if="effectiveDadForm.venueRows?.length" class="overflow-x-auto">
                    <table class="w-full text-left text-xs">
                      <thead class="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
                        <tr>
                          <th class="p-2.5">Venue</th>
                          <th class="p-2.5">Specified Date</th>
                          <th class="p-2.5">Duration</th>
                          <th class="p-2.5">Remarks</th>
                        </tr>
                      </thead>
                      <tbody class="divide-y divide-slate-100">
                        <tr v-for="(vRow, i) in effectiveDadForm.venueRows" :key="i">
                          <td class="p-2.5 font-semibold text-slate-900">{{ vRow.venue }}</td>
                          <td class="p-2.5 text-slate-600">{{ vRow.specifiedDate }}</td>
                          <td class="p-2.5 text-slate-600">{{ vRow.duration }}</td>
                          <td class="p-2.5 text-slate-500">{{ vRow.remarks || '—' }}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p v-else class="text-xs text-slate-500 italic">No venue reservation rows listed.</p>
                </div>

                <div class="space-y-2 pt-2 border-t border-slate-100">
                  <h5 class="text-xs font-bold text-slate-800">Campus Facilities</h5>
                  <div v-if="effectiveDadForm.campusFacilities?.length" class="overflow-x-auto">
                    <table class="w-full text-left text-xs">
                      <thead class="bg-slate-50 text-slate-500 font-semibold border-b border-slate-200">
                        <tr>
                          <th class="p-2.5">Qty</th>
                          <th class="p-2.5">Description</th>
                          <th class="p-2.5">Duration</th>
                          <th class="p-2.5">Remarks / Status</th>
                        </tr>
                      </thead>
                      <tbody class="divide-y divide-slate-100">
                        <tr v-for="(fac, i) in effectiveDadForm.campusFacilities" :key="i">
                          <td class="p-2.5 font-bold text-slate-900">{{ fac.quantity }}</td>
                          <td class="p-2.5 text-slate-800 font-medium">{{ fac.description }}</td>
                          <td class="p-2.5 text-slate-600">{{ fac.duration }}</td>
                          <td class="p-2.5 text-slate-500">{{ fac.remarks || '—' }}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p v-else class="text-xs text-slate-500 italic">
                    None requested.
                  </p>
                </div>
              </template>
            </div>

            <!-- G. Sustainable Development Goals Achieved -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-3">
              <h4 class="text-sm font-bold text-slate-900">G. Sustainable Development Goals Achieved</h4>
              <div v-if="effectiveDadForm.sdgsAchieved?.length" class="flex flex-wrap gap-2">
                <span
                  v-for="sdg in effectiveDadForm.sdgsAchieved"
                  :key="sdg"
                  class="px-3 py-1 text-xs font-bold rounded-lg bg-teal-50 text-teal-800 border border-teal-200/80"
                >
                  {{ sdg }}
                </span>
              </div>
              <p v-else class="text-xs text-slate-500 italic">
                None selected.
              </p>
            </div>

            <!-- Supporting Documents & Reference Images -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-3">
              <h4 class="text-sm font-bold text-slate-900">Supporting Documents &amp; Reference Images ({{ effectiveDadForm.attachmentFiles?.length || 0 }})</h4>
              <div v-if="effectiveDadForm.attachmentFiles?.length" class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div
                  v-for="(att, idx) in effectiveDadForm.attachmentFiles"
                  :key="idx"
                  class="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 bg-slate-50/80 text-xs"
                >
                  <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-9 h-9 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center shrink-0 overflow-hidden">
                      <img
                        v-if="getAttachmentUrl(att) && isImageAttachment(getAttachmentName(att))"
                        :src="getAttachmentUrl(att)"
                        :alt="getAttachmentName(att)"
                        class="w-full h-full object-cover"
                      />
                      <Paperclip v-else class="w-4 h-4" />
                    </div>
                    <span class="truncate font-semibold text-slate-800" :title="getAttachmentName(att)">
                      {{ getAttachmentName(att) }}
                    </span>
                  </div>
                  <div v-if="getAttachmentUrl(att)" class="flex items-center gap-1 shrink-0">
                    <a
                      :href="getAttachmentUrl(att)"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="p-1.5 text-slate-500 hover:text-blue-700 rounded-lg hover:bg-blue-50"
                      title="View File"
                    >
                      <ExternalLink class="w-3.5 h-3.5" />
                    </a>
                    <a
                      :href="buildFileActionUrl(getAttachmentUrl(att), true)"
                      :download="getAttachmentName(att)"
                      class="p-1.5 text-slate-500 hover:text-emerald-700 rounded-lg hover:bg-emerald-50"
                      title="Download File"
                    >
                      <Download class="w-3.5 h-3.5" />
                    </a>
                  </div>
                </div>
              </div>
              <p v-else class="text-xs text-slate-500 italic">None attached.</p>
            </div>

            <!-- Official Signatories (6-Block Routing) -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-3">
              <h4 class="text-sm font-bold text-slate-900">Official Signatories (6-Block Routing)</h4>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div class="bg-slate-50/80 p-3 rounded-xl border border-slate-200/80">
                  <span class="text-slate-500 block text-[11px]">(1) Prepared by:</span>
                  <strong class="text-slate-900 uppercase">{{ dadPreparedSig.name }}</strong>
                  <span class="text-slate-600 block text-[11px]">{{ dadPreparedSig.role }}</span>
                </div>
                <div class="bg-slate-50/80 p-3 rounded-xl border border-slate-200/80">
                  <span class="text-slate-500 block text-[11px]">(4) Funds Cleared by:</span>
                  <strong class="text-slate-900 uppercase">RHODA D. PERPETUA, CPA</strong>
                  <span class="text-slate-600 block text-[11px]">Vice Chancellor for Administration and Finance</span>
                </div>
                <div class="bg-slate-50/80 p-3 rounded-xl border border-slate-200/80">
                  <span class="text-slate-500 block text-[11px]">(2) Reviewed by:</span>
                  <strong class="text-slate-900 uppercase">SYLVIA C. LABIAL, RPM</strong>
                  <span class="text-slate-600 block text-[11px]">Director, OSD</span>
                </div>
                <div class="bg-slate-50/80 p-3 rounded-xl border border-slate-200/80">
                  <span class="text-slate-500 block text-[11px]">(5) Approved by:</span>
                  <strong class="text-slate-900 uppercase">ELNOR C. ROA, PhD</strong>
                  <span class="text-slate-600 block text-[11px]">Chancellor</span>
                </div>
                <div class="bg-slate-50/80 p-3 rounded-xl border border-slate-200/80">
                  <span class="text-slate-500 block text-[11px]">(3) Endorsed by:</span>
                  <strong class="text-slate-900 uppercase">ARLEEN B. UY, MPA</strong>
                  <span class="text-slate-600 block text-[11px]">Vice Chancellor for Student Affairs and Services</span>
                </div>
                <div class="bg-slate-50/80 p-3 rounded-xl border border-slate-200/80">
                  <span class="text-slate-500 block text-[11px]">(6) Recorded by:</span>
                  <strong class="text-slate-900 uppercase">RAFAEL J. VICENTE</strong>
                  <span class="text-slate-600 block text-[11px]">Monitoring and Evaluation Personnel</span>
                </div>
              </div>
            </div>

            <!-- Comments & Feedback -->
            <div class="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-2">
              <h4 class="text-sm font-bold text-slate-900">Comments & Feedback</h4>
              <p v-if="!activity.designForm?.isCompleted" class="text-xs text-amber-700 leading-relaxed italic">
                Detailed Activity Design (DAD) form has not been filled out yet. Complete and submit the DAD form to unlock Adviser and administrative review.
              </p>
              <p v-else class="text-xs text-slate-600 leading-relaxed italic">
                Review Board Notes: Submitted for review subject to venue clearance and compliance with MSUN Student Affairs guidelines.
              </p>
            </div>

            <!-- Approver Action Buttons: Approve, Defer (Authorized Approver ONLY) -->
            <div v-if="isApprovalModule" class="flex items-center justify-end gap-2.5 pt-3 mt-4 border-t border-slate-100 flex-wrap sm:flex-nowrap">
              <template v-if="!activity.designForm?.isCompleted">
                <span class="text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-lg flex items-center gap-1.5">
                  <Lock class="w-3.5 h-3.5 text-amber-600" />
                  <span>Approval Locked • DAD Form has not been filled out yet</span>
                </span>
              </template>
              <template v-else-if="isDeferred">
                <span class="text-xs font-semibold text-rose-800 bg-rose-50 border border-rose-200 px-3 py-1.5 rounded-lg flex items-center gap-1.5">
                  <RotateCcw class="w-3.5 h-3.5 text-rose-600" />
                  <span>Deferred for Revision • Returned to {{ activity.orgId }}</span>
                </span>
              </template>
              <template v-else-if="activeStagePermission.canApprove || activeStagePermission.canDefer">
                <button
                  v-if="activeStagePermission.canApprove"
                  @click="isApproveModalOpen = true"
                  :disabled="isAdvancingStep"
                  class="btn-success disabled:opacity-60 disabled:cursor-wait"
                  title="Approve Detailed Activity Design proposal"
                >
                  <Loader2 v-if="isAdvancingStep" class="w-4 h-4 animate-spin" />
                  <CheckCircle2 v-else class="w-4 h-4" />
                  <span>{{ isAdvancingStep ? 'Approving...' : 'Approve' }}</span>
                </button>

                <button
                  v-if="activeStagePermission.canDefer"
                  @click="openDeferModalFromTab"
                  :disabled="isAdvancingStep"
                  class="btn-warning disabled:opacity-60"
                  title="Defer activity proposal for revision and return to organization"
                >
                  <RotateCcw class="w-4 h-4" />
                  <span>Defer</span>
                </button>
              </template>

              <template v-else>
                <span class="text-xs font-semibold text-slate-500 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-lg flex items-center gap-1.5">
                  <Lock class="w-3.5 h-3.5 text-slate-400" />
                  <span>View Only • Awaiting {{ activeStagePermission.expectedTitle || 'Approval' }}</span>
                </span>
              </template>
            </div>
          </div>

          <!-- TAB 2: ACCOMPLISHMENT REPORT DETAILS -->
          <div v-else-if="activeTab === 'accomplishment'" class="space-y-4">
            <!-- Top Banner (Submitted & Locked OR Draft / Empty Action Card) -->
            <div v-if="activity.accomplishmentForm?.isCompleted" class="bg-emerald-50/70 rounded-xl border border-emerald-200/80 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="flex items-center gap-3">
                <div class="p-2 rounded-lg bg-emerald-600 text-white shadow-2xs">
                  <Award class="w-5 h-5" />
                </div>
                <div>
                  <div class="flex items-center gap-2">
                    <h4 class="text-sm font-bold text-slate-900">Activity Accomplishment Report</h4>
                    <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 inline-flex items-center gap-1">
                      <Lock class="w-2.5 h-2.5" />
                      <span>Submitted &amp; Locked</span>
                    </span>
                  </div>
                  <p class="text-xs text-slate-500 mt-0.5">
                    Submitted by: <strong class="text-slate-700">{{ effectiveAccomplishmentForm.submittedBy || activity.proposedBy }}</strong>
                    <span v-if="effectiveAccomplishmentForm.submittedDate"> • {{ effectiveAccomplishmentForm.submittedDate }}</span>
                  </p>
                </div>
              </div>

              <!-- Official Document Preview & Read-Only Form View -->
              <div class="flex items-center gap-2 flex-wrap shrink-0">
                <button
                  type="button"
                  @click="isAccomplishmentFormOpen = true"
                  class="px-3 py-1.5 bg-slate-700 hover:bg-slate-800 text-white font-bold text-xs rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs active:scale-95"
                  title="View submitted Accomplishment Report form (Read-Only)"
                >
                  <Lock class="w-3.5 h-3.5 text-white" />
                  <span>View Form (Read-Only)</span>
                </button>
                <button
                  type="button"
                  @click="handleOpenAccomplishmentPreview"
                  class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs active:scale-95"
                  title="Preview official printable document"
                >
                  <Eye class="w-3.5 h-3.5 text-white" />
                  <span>Preview</span>
                </button>
              </div>
            </div>

            <!-- Action / Empty State Card when Report Not Submitted Yet -->
            <div v-else class="bg-slate-50/70 rounded-xl border border-dashed border-slate-300 p-6 text-center space-y-3">
              <div class="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200/60 flex items-center justify-center mx-auto">
                <Award class="w-5 h-5" />
              </div>
              <div>
                <h4 class="text-sm font-bold text-slate-900">
                  {{ hasAccomplishmentContent ? 'Accomplishment Report Draft in Progress' : 'No Accomplishment Report Filed' }}
                </h4>
                <p class="text-xs text-slate-500 max-w-md mx-auto mt-1">
                  Post-execution accomplishment reports record actual attendance, KPI outcomes, financial liquidation, photo proof, and evaluation insights.
                </p>
              </div>
              <!-- Locked state if DAD hasn't completed OVCSAS approval -->
              <div v-if="!isDadApprovedByOvcsas" class="pt-2">
                <div class="p-4 bg-amber-50/90 rounded-2xl border border-amber-200/90 text-amber-950 max-w-lg mx-auto text-left space-y-2.5 shadow-2xs">
                  <div class="flex items-center gap-2 font-extrabold text-sm text-amber-900">
                    <div class="w-6 h-6 rounded-lg bg-amber-200/80 text-amber-900 flex items-center justify-center shrink-0">
                      <Lock class="w-3.5 h-3.5" />
                    </div>
                    <span>Accomplishment Report Locked</span>
                  </div>
                  <p class="text-xs text-amber-800 leading-relaxed">
                    The <strong>Detailed Activity Design (DAD)</strong> approval must reach and complete official approval by the <strong>Office of the Vice Chancellor for Student Affairs and Services (OVCSAS)</strong> before the accomplishment report can be filled up or submitted.
                  </p>
                  <div class="flex items-center justify-between text-[11px] pt-1 border-t border-amber-200/70 text-amber-900 font-semibold">
                    <span>Current Workflow Progress:</span>
                    <span class="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 font-bold">
                      {{ activity.approvalStage || 'Preliminary Review' }}
                    </span>
                  </div>
                </div>
              </div>
              <!-- ONLY the student organization for this activity can fill up the accomplishment report once OVCSAS approves -->
              <div v-else-if="canFillAccomplishment" class="pt-2 flex items-center justify-center gap-2 flex-wrap">
                <button
                  @click="handleOpenAccomplishmentForm"
                  class="btn-success btn-sm inline-flex items-center gap-1.5 cursor-pointer font-bold shadow-xs active:scale-95"
                >
                  <Edit3 class="w-3.5 h-3.5" />
                  <span>{{ hasAccomplishmentContent ? 'Continue Accomplishment Report' : 'Fill Accomplishment Report' }}</span>
                </button>
                <button
                  v-if="hasAccomplishmentContent"
                  type="button"
                  @click="handleOpenAccomplishmentPreview"
                  class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs active:scale-95"
                >
                  <Eye class="w-3.5 h-3.5 text-white" />
                  <span>Preview</span>
                </button>
              </div>
              <div v-else class="pt-2">
                <div class="text-xs font-semibold text-slate-500 bg-slate-100 border border-slate-200 px-4 py-2 rounded-xl inline-flex items-center gap-2 mx-auto">
                  <Lock class="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span>Awaiting submission: Only <strong>{{ activity.orgId }} Student Organization</strong> can fill up this accomplishment report.</span>
                </div>
              </div>
            </div>

            <!-- Full Accomplishment Report Details (when submitted or draft data exists) -->
            <div v-if="hasAccomplishmentContent" class="space-y-4">
              <!-- Quick Metrics Grid -->
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div class="bg-white rounded-xl border border-slate-200/80 p-3.5 shadow-2xs">
                  <span class="text-slate-400 text-[10px] uppercase font-semibold">Actual Attendance</span>
                  <div class="text-lg font-extrabold text-slate-900 mt-0.5">
                    {{ effectiveAccomplishmentForm.actualAttendance ?? activity.targetParticipants ?? 0 }} Pax
                  </div>
                  <p class="text-[11px] text-slate-500 mt-0.5">Target was {{ activity.targetParticipants || 0 }} students</p>
                </div>

                <div class="bg-white rounded-xl border border-slate-200/80 p-3.5 shadow-2xs">
                  <div class="flex items-center justify-between">
                    <span class="text-slate-400 text-[10px] uppercase font-semibold">Budget (DAD vs ACRPT)</span>
                    <span class="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">Reconciled</span>
                  </div>
                  <div class="text-sm font-extrabold text-slate-900 mt-0.5 flex items-baseline gap-1.5">
                    <span class="text-blue-900" title="Estimated Budget from DAD Form">₱{{ Number(effectiveAccomplishmentForm.proposedBudget ?? effectiveDadForm.proposedBudget ?? activity.budget ?? 0).toLocaleString() }}</span>
                    <span class="text-slate-400 text-xs">/</span>
                    <span class="text-emerald-700" title="Actual Budget from ACRPT Form">₱{{ Number(effectiveAccomplishmentForm.actualBudget ?? effectiveAccomplishmentForm.proposedBudget ?? activity.budget ?? 0).toLocaleString() }}</span>
                  </div>
                  <p class="text-[10px] text-slate-500 mt-0.5">Estimated (DAD) vs. Actual (ACRPT)</p>
                </div>

                <div class="bg-white rounded-xl border border-slate-200/80 p-3.5 shadow-2xs">
                  <span class="text-slate-400 text-[10px] uppercase font-semibold">Photo Proof Drive Link</span>
                  <div class="mt-1">
                    <a
                      v-if="effectiveAccomplishmentForm.photoProofDriveLink"
                      :href="effectiveAccomplishmentForm.photoProofDriveLink"
                      target="_blank"
                      class="inline-flex items-center gap-1 text-xs font-bold text-teal-700 hover:text-teal-900 underline truncate max-w-full"
                    >
                      <span>Google Drive Folder</span>
                      <ExternalLink class="w-3 h-3 shrink-0" />
                    </a>
                    <span v-else class="text-xs text-slate-400">None attached</span>
                  </div>
                </div>
              </div>

              <!-- Basic Information -->
              <div class="bg-white rounded-xl border border-slate-200/80 p-4 space-y-3 shadow-2xs text-xs">
                <h5 class="text-xs font-bold text-slate-900 border-b border-slate-100 pb-2 uppercase tracking-wider">
                  Basic Information
                </h5>
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-y-2.5 gap-x-4">
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Activity Title</span> <strong class="text-slate-900">{{ effectiveAccomplishmentForm.activityTitle || effectiveDadForm.activityTitle || activity.programActivity || activity.title }}</strong></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Control Number</span> <strong class="text-slate-800">{{ accompControlNo }}</strong></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Office Code</span> <span class="text-slate-800 font-medium">{{ effectiveAccomplishmentForm.officeCode || effectiveDadForm.officeCode || `OVCSAS-OSD-${activity.orgId || 'SSC'}` }}</span></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Date Prepared</span> <span class="text-slate-800 font-medium">{{ effectiveAccomplishmentForm.datePrepared || effectiveAccomplishmentForm.submittedDate || '—' }}</span></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Department</span> <span class="text-slate-800 font-medium">{{ effectiveAccomplishmentForm.department || effectiveDadForm.department || '—' }}</span></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Unit/College</span> <span class="text-slate-800 font-medium">{{ effectiveAccomplishmentForm.unitCollege || effectiveDadForm.unitCollege || activity.orgId || '—' }}</span></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Venue</span> <span class="text-slate-800 font-medium">{{ effectiveAccomplishmentForm.venue || effectiveDadForm.venue || activity.venue || '—' }}</span></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Proposed Budget (DAD)</span> <strong class="text-blue-900">₱{{ Number(effectiveAccomplishmentForm.proposedBudget ?? effectiveDadForm.proposedBudget ?? activity.budget ?? 0).toLocaleString() }}</strong></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Actual Budget Spent (ACRPT)</span> <strong class="text-emerald-700">₱{{ Number(effectiveAccomplishmentForm.actualBudget ?? effectiveAccomplishmentForm.proposedBudget ?? activity.budget ?? 0).toLocaleString() }}</strong></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Result Code</span> <span class="text-slate-800 font-medium">{{ effectiveAccomplishmentForm.resultCode || effectiveDadForm.resultCode || 'None' }}</span></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Budget Source</span> <span class="text-slate-800 font-medium">{{ effectiveAccomplishmentForm.budgetSource || effectiveDadForm.budgetSource || activity.fundSource || '—' }}</span></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Date of Implementation</span> <span class="text-slate-800 font-medium">{{ effectiveAccomplishmentForm.dateOfImplementation || effectiveDadForm.dateImplementation || activity.startDate || '—' }}</span></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Included in PDB</span> <span class="text-slate-800 font-medium">Year: {{ effectiveAccomplishmentForm.pdbYear || effectiveDadForm.includedInPdsYear || '2026' }}, Status: {{ effectiveAccomplishmentForm.pdbIncluded !== false ? 'Yes' : 'No' }}</span></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Email Address</span> <span class="text-slate-800 font-medium">{{ effectiveAccomplishmentForm.emailAddress || effectiveDadForm.emailAddress || '—' }}</span></div>
                  <div><span class="text-slate-400 block text-[10px] font-semibold">Duration</span> <span class="text-slate-800 font-medium">{{ accompDurationDisplay }}</span></div>
                </div>
              </div>

              <!-- A. Objectives -->
              <div class="bg-white rounded-xl border border-slate-200/80 p-4 space-y-2 shadow-2xs">
                <h5 class="text-xs font-bold text-slate-900 border-b border-slate-100 pb-2 uppercase tracking-wider">A. Objective/s</h5>
                <ul v-if="(effectiveAccomplishmentForm.objectives || []).filter(Boolean).length" class="list-decimal list-inside space-y-1 text-xs text-slate-700">
                  <li v-for="(obj, i) in (effectiveAccomplishmentForm.objectives || []).filter(Boolean)" :key="i">{{ obj }}</li>
                </ul>
                <p v-else class="text-xs text-slate-500 italic">None specified</p>
              </div>

              <!-- B. Narrative Report -->
              <div class="bg-white rounded-xl border border-slate-200/80 p-4 space-y-2 shadow-2xs">
                <h5 class="text-xs font-bold text-slate-900 border-b border-slate-100 pb-2 uppercase tracking-wider">B. Narrative Report</h5>
                <p class="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                  {{ effectiveAccomplishmentForm.narrativeReport || effectiveAccomplishmentForm.attendanceSummary || 'No narrative report provided.' }}
                </p>
              </div>

              <!-- C. Actual Accomplishment & Rating -->
              <div class="bg-white rounded-xl border border-slate-200/80 p-4 space-y-2.5 shadow-2xs">
                <h5 class="text-xs font-bold text-slate-900 border-b border-slate-100 pb-2 uppercase tracking-wider">C. Actual Accomplishment &amp; Rating</h5>
                <div v-if="effectiveAccomplishmentForm.accomplishmentRows?.length" class="overflow-x-auto border border-slate-200 rounded-lg">
                  <table class="w-full text-left text-xs">
                    <thead class="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                      <tr>
                        <th class="p-2">Objective</th>
                        <th class="p-2">Expected Output</th>
                        <th class="p-2">Actual Accomplishment</th>
                        <th class="p-2">Rating (1-4)</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100">
                      <tr v-for="(row, rIdx) in effectiveAccomplishmentForm.accomplishmentRows" :key="rIdx">
                        <td class="p-2 font-semibold text-slate-900">{{ row.objective || row.objectiveNo || (rIdx + 1) }}</td>
                        <td class="p-2 text-slate-600">{{ row.expectedOutput || '—' }}</td>
                        <td class="p-2 text-slate-600">{{ row.actualAccomplishment || '—' }}</td>
                        <td class="p-2 font-bold text-blue-900">{{ row.rating || '—' }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p v-else class="text-xs text-slate-500 italic">No accomplishment rows added.</p>
              </div>

              <!-- D. Photo Documentation -->
              <div class="bg-white rounded-xl border border-slate-200/80 p-4 space-y-2.5 shadow-2xs">
                <h5 class="text-xs font-bold text-slate-900 border-b border-slate-100 pb-2 uppercase tracking-wider">
                  D. Photo Documentation ({{ effectiveAccomplishmentForm.photoFiles?.length || 0 }})
                </h5>
                <div v-if="effectiveAccomplishmentForm.photoFiles?.length" class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div
                    v-for="(photo, pIdx) in effectiveAccomplishmentForm.photoFiles"
                    :key="pIdx"
                    class="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden"
                  >
                    <a
                      v-if="getAttachmentUrl(photo)"
                      :href="getAttachmentUrl(photo)"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="block h-40 bg-slate-100 overflow-hidden"
                    >
                      <img
                        :src="getAttachmentUrl(photo)"
                        :alt="getAttachmentName(photo)"
                        class="w-full h-full object-cover hover:scale-105 transition-transform duration-200"
                      />
                    </a>
                    <div class="flex items-center justify-between gap-2 p-2.5 text-xs">
                      <span class="truncate font-semibold text-slate-800 flex items-center gap-1.5">
                        <ImageIcon class="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        {{ getAttachmentName(photo) }}
                      </span>
                      <div v-if="getAttachmentUrl(photo)" class="flex items-center gap-1 shrink-0">
                        <a :href="getAttachmentUrl(photo)" target="_blank" rel="noopener noreferrer" class="p-1 text-slate-500 hover:text-blue-700" title="View Full Photo"><ExternalLink class="w-3.5 h-3.5" /></a>
                        <a :href="buildFileActionUrl(getAttachmentUrl(photo), true)" :download="getAttachmentName(photo)" class="p-1 text-slate-500 hover:text-emerald-700" title="Download Photo"><Download class="w-3.5 h-3.5" /></a>
                      </div>
                    </div>
                  </div>
                </div>
                <p v-else class="text-xs text-slate-500 italic">No photo documentation uploaded.</p>
              </div>

              <!-- E, F, G: Evaluation, Remarks & Next Steps -->
              <div class="bg-white rounded-xl border border-slate-200/80 p-4 space-y-4 shadow-2xs">
                <div>
                  <h5 class="text-xs font-bold text-slate-900 border-b border-slate-100 pb-2 mb-2 uppercase tracking-wider">E. Summary of Evaluations</h5>
                  <p class="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                    {{ effectiveAccomplishmentForm.summaryOfEvaluations || effectiveAccomplishmentForm.keyOutcomes || 'None specified' }}
                  </p>
                </div>
                <div>
                  <h5 class="text-xs font-bold text-slate-900 border-b border-slate-100 pb-2 mb-2 uppercase tracking-wider">F. Remarks / Comments / Suggestions</h5>
                  <p class="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                    {{ effectiveAccomplishmentForm.remarksComments || effectiveAccomplishmentForm.financialLiquidationSummary || 'None specified' }}
                  </p>
                </div>
                <div>
                  <h5 class="text-xs font-bold text-slate-900 border-b border-slate-100 pb-2 mb-2 uppercase tracking-wider">G. Next Steps / Plan of Action</h5>
                  <p class="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                    {{ effectiveAccomplishmentForm.nextStepsPlanOfAction || effectiveAccomplishmentForm.challengesAndRecommendations || 'None specified' }}
                  </p>
                </div>
              </div>

              <!-- H. Official Verification & Supporting Documents -->
              <div class="bg-white rounded-xl border border-slate-200/80 p-4 space-y-3 shadow-2xs">
                <h5 class="text-xs font-bold text-slate-900 border-b border-slate-100 pb-2 uppercase tracking-wider">
                  H. Official Verification &amp; Supporting Documents
                </h5>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  <div
                    v-for="doc in [
                      { label: 'Scanned DAD (Approved)', name: effectiveAccomplishmentForm.scannedDadFile, url: effectiveAccomplishmentForm.scannedDadUrl, emptyText: 'Not uploaded' },
                      { label: 'Special Order (SO)', name: effectiveAccomplishmentForm.specialOrderFile, url: effectiveAccomplishmentForm.specialOrderUrl, emptyText: 'Not uploaded' },
                      { label: 'Attendance Record', name: effectiveAccomplishmentForm.attendanceFile, url: effectiveAccomplishmentForm.attendanceUrl, emptyText: 'Not uploaded' },
                      { label: 'Program Flow', name: effectiveAccomplishmentForm.programFlowFile, url: effectiveAccomplishmentForm.programFlowUrl, emptyText: 'None attached' }
                    ]"
                    :key="doc.label"
                    class="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 bg-slate-50/80"
                  >
                    <div class="min-w-0">
                      <span class="text-[10px] font-bold text-slate-500 block">{{ doc.label }}</span>
                      <span v-if="doc.name" class="font-semibold text-slate-800 truncate block">{{ doc.name }}</span>
                      <span v-else class="italic text-slate-400 block">{{ doc.emptyText }}</span>
                    </div>
                    <div v-if="doc.url" class="flex items-center gap-1 shrink-0">
                      <a :href="doc.url" target="_blank" rel="noopener noreferrer" class="p-1.5 text-slate-500 hover:text-blue-700 rounded-lg hover:bg-blue-50" title="View Document"><ExternalLink class="w-3.5 h-3.5" /></a>
                      <a :href="buildFileActionUrl(doc.url, true)" :download="doc.name" class="p-1.5 text-slate-500 hover:text-emerald-700 rounded-lg hover:bg-emerald-50" title="Download Document"><Download class="w-3.5 h-3.5" /></a>
                    </div>
                  </div>
                </div>

                <div class="pt-1">
                  <span class="text-[11px] font-bold text-slate-600 block mb-1.5">
                    Supporting Attachments ({{ effectiveAccomplishmentForm.attachments?.length || 0 }}):
                  </span>
                  <div v-if="effectiveAccomplishmentForm.attachments?.length" class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    <div
                      v-for="(att, aIdx) in (effectiveAccomplishmentForm.attachments || [])"
                      :key="`att-${aIdx}`"
                      class="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 bg-slate-50/80"
                    >
                      <div class="flex items-center gap-2 min-w-0">
                        <Paperclip class="w-3.5 h-3.5 text-blue-600 shrink-0" />
                        <span class="font-semibold text-slate-800 truncate">{{ getAttachmentName(att) }}</span>
                      </div>
                      <div v-if="getAttachmentUrl(att)" class="flex items-center gap-1 shrink-0">
                        <a :href="getAttachmentUrl(att)" target="_blank" rel="noopener noreferrer" class="p-1.5 text-slate-500 hover:text-blue-700 rounded-lg hover:bg-blue-50" title="View Document"><ExternalLink class="w-3.5 h-3.5" /></a>
                        <a :href="buildFileActionUrl(getAttachmentUrl(att), true)" :download="getAttachmentName(att)" class="p-1.5 text-slate-500 hover:text-emerald-700 rounded-lg hover:bg-emerald-50" title="Download Document"><Download class="w-3.5 h-3.5" /></a>
                      </div>
                    </div>
                  </div>
                  <p v-else class="text-xs text-slate-500 italic">None attached.</p>
                </div>
              </div>

              <!-- Official Signatories -->
              <div class="bg-white rounded-xl border border-slate-200/80 p-4 space-y-3 shadow-2xs text-xs">
                <h5 class="text-xs font-bold text-slate-900 border-b border-slate-100 pb-2 uppercase tracking-wider">Official Signatories</h5>
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div class="p-2.5 bg-slate-50/80 rounded-lg border border-slate-200/80">
                    <span class="text-slate-500 block text-[10px] uppercase font-semibold">(1) Prepared by:</span>
                    <strong class="text-slate-900 block mt-0.5">{{ accompPreparedSig.name }}</strong>
                    <span class="text-slate-600 text-[11px]">{{ accompPreparedSig.position }}</span>
                  </div>
                  <div class="p-2.5 bg-slate-50/80 rounded-lg border border-slate-200/80">
                    <span class="text-slate-500 block text-[10px] uppercase font-semibold">(2) Reviewed by:</span>
                    <strong class="text-slate-900 block mt-0.5">{{ accompReviewedSig.name }}</strong>
                    <span class="text-slate-600 text-[11px]">{{ accompReviewedSig.position }}</span>
                  </div>
                  <div class="p-2.5 bg-slate-50/80 rounded-lg border border-slate-200/80">
                    <span class="text-slate-500 block text-[10px] uppercase font-semibold">(3) Recorded by:</span>
                    <strong class="text-slate-900 block mt-0.5">{{ accompRecordedSig.name }}</strong>
                    <span class="text-slate-600 text-[11px]">{{ accompRecordedSig.position }}</span>
                  </div>
                </div>
              </div>
            </div>

            <!-- Approver Action Buttons: Approve, Defer (Authorized Approver ONLY) -->
            <div v-if="isApprovalModule" class="flex items-center justify-end gap-2.5 pt-3 mt-4 border-t border-slate-100 flex-wrap sm:flex-nowrap">
              <template v-if="isDeferred">
                <span class="text-xs font-semibold text-rose-800 bg-rose-50 border border-rose-200 px-3 py-1.5 rounded-lg flex items-center gap-1.5">
                  <RotateCcw class="w-3.5 h-3.5 text-rose-600" />
                  <span>Deferred for Revision • Returned to {{ activity.orgId }}</span>
                </span>
              </template>
              <template v-else-if="activeStagePermission.canApprove || activeStagePermission.canDefer">
                <button
                  v-if="activeStagePermission.canApprove"
                  @click="isApproveModalOpen = true"
                  :disabled="isAdvancingStep"
                  class="btn-success disabled:opacity-60 disabled:cursor-wait"
                  title="Approve Accomplishment Report"
                >
                  <Loader2 v-if="isAdvancingStep" class="w-4 h-4 animate-spin" />
                  <CheckCircle2 v-else class="w-4 h-4" />
                  <span>{{ isAdvancingStep ? 'Approving...' : 'Approve' }}</span>
                </button>

                <button
                  v-if="activeStagePermission.canDefer"
                  @click="openDeferModalFromTab"
                  :disabled="isAdvancingStep"
                  class="btn-warning disabled:opacity-60"
                  title="Defer report for revision and return to organization"
                >
                  <RotateCcw class="w-4 h-4" />
                  <span>Defer</span>
                </button>
              </template>

              <template v-else>
                <span class="text-xs font-semibold text-slate-500 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-lg flex items-center gap-1.5">
                  <Lock class="w-3.5 h-3.5 text-slate-400" />
                  <span>View Only • Awaiting {{ activeStagePermission.expectedTitle || 'Approval' }}</span>
                </span>
              </template>
            </div>
          </div>
        </div>

        <!-- Footer -->
        <div class="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between">
          <span class="text-[11px] text-slate-400">
            MSUN Activity Details &amp; Design (DAD)
          </span>

          <div class="flex items-center gap-2.5">
            <button
              @click="isMinimized = true"
              class="btn-secondary"
            >
              <Minimize2 class="w-3.5 h-3.5" />
              <span>Minimize</span>
            </button>
            <button
              @click="emit('close')"
              class="btn-secondary cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>

        <!-- Nested Form Modals -->
        <ActivityDesignFormModal
          :is-open="isDesignFormOpen"
          :activity="activity"
          :read-only="!canEditDadForm"
          :current-user="currentUser"
          :all-activities="allActivities"
          @close="isDesignFormOpen = false; draftRefreshTick++"
          @save="handleSaveDesignForm"
          @save-draft="handleSaveDesignDraft"
        />

        <ActivityAccomplishmentFormModal
          :is-open="isAccomplishmentFormOpen"
          :activity="activity"
          :current-user="currentUser"
          :read-only="!canFillAccomplishment"
          @close="isAccomplishmentFormOpen = false; draftRefreshTick++"
          @save="handleSaveAccomplishmentForm"
          @save-draft="handleSaveAccomplishmentDraft"
        />

        <DadDocumentModal
          :is-open="isDadDocumentModalOpen"
          :activity="activity"
          :form-overrides="dadFormOverridesPayload"
          @close="isDadDocumentModalOpen = false"
        />

        <AccomplishmentDocumentModal
          :is-open="isAccomplishmentDocModalOpen"
          :activity="activity"
          :form-overrides="accompFormOverridesPayload"
          @close="isAccomplishmentDocModalOpen = false"
        />

        <!-- APPROVAL CONFIRMATION MODAL OVERLAY -->
        <div
          v-if="isApproveModalOpen"
          class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in duration-200"
        >
          <div class="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-200">
            <div class="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <div class="flex items-center gap-2">
                  <span class="px-2 py-0.5 bg-emerald-100 text-emerald-900 rounded font-extrabold text-[10px] uppercase">
                    Official Institutional Sign-Off
                  </span>
                  <span class="text-xs text-slate-500 font-semibold">
                    {{ activeTab === 'accomplishment' ? 'Phase 2: Accomplishment Report' : 'Phase 1: Detailed Design' }}
                  </span>
                </div>
                <h3 class="text-base font-extrabold text-slate-900 mt-1">
                  Confirm Document Approval
                </h3>
              </div>
              <button
                @click="isApproveModalOpen = false"
                class="text-slate-400 hover:text-slate-700 p-1 rounded-lg transition-colors cursor-pointer"
              >
                <X class="w-5 h-5" />
              </button>
            </div>

            <div class="mt-4 space-y-3.5">
              <!-- Top Box: Approval Summary -->
              <div class="p-4 bg-blue-50/70 border border-blue-200 rounded-2xl flex items-start gap-3 text-xs">
                <div class="w-6 h-6 rounded-full bg-blue-700 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-2xs">
                  <Info class="w-3.5 h-3.5" />
                </div>
                <div class="space-y-1 min-w-0">
                  <h4 class="font-extrabold text-blue-900 text-sm">Approval Summary</h4>
                  <p class="text-blue-900 text-xs">
                    <strong class="font-extrabold text-blue-950">Approving:</strong>
                    <span class="text-blue-800 ml-1 font-medium">{{ activity.programActivity || activity.title }} | {{ activeTab === 'accomplishment' ? 'Activity Accomplishment Report' : 'Detailed Activity Design' }}</span>
                  </p>
                  <p class="text-blue-900 text-xs">
                    <strong class="font-extrabold text-blue-950">Organization:</strong>
                    <span class="text-blue-800 ml-1 font-medium">{{ org?.name || activity.orgId }}</span>
                  </p>
                </div>
              </div>

              <!-- Bottom Box: Wet Signature Process -->
              <div class="p-4 bg-emerald-50/80 border border-emerald-300 rounded-2xl space-y-2.5 text-xs">
                <div class="flex items-center gap-2">
                  <FileText class="w-5 h-5 text-emerald-600 font-bold" />
                  <h4 class="font-extrabold text-emerald-700 text-sm sm:text-base">Wet Signature Process</h4>
                </div>
                <ol class="space-y-2 text-emerald-700 font-semibold text-xs leading-relaxed pl-1">
                  <li class="flex items-start gap-1.5">
                    <span class="font-extrabold shrink-0">1.</span>
                    <span>The document has been approved successfully.</span>
                  </li>
                  <li class="flex items-start gap-1.5">
                    <span class="font-extrabold shrink-0">2.</span>
                    <span>The approved document will be printed for physical signing.</span>
                  </li>
                  <li class="flex items-start gap-1.5">
                    <span class="font-extrabold shrink-0">3.</span>
                    <span>Organization representatives must personally deliver the document to the approvers' offices for wet signature completion.</span>
                  </li>
                </ol>
              </div>
            </div>

            <div class="flex items-center justify-end gap-2.5 mt-5 pt-3 border-t border-slate-100">
              <button
                @click="isApproveModalOpen = false"
                class="btn-secondary"
              >
                Cancel
              </button>
              <button
                @click="handleConfirmApprove"
                :disabled="isAdvancingStep"
                class="btn-success disabled:opacity-60 disabled:cursor-wait"
              >
                <Loader2 v-if="isAdvancingStep" class="w-4 h-4 animate-spin" />
                <CheckCircle2 v-else class="w-4 h-4" />
                <span>{{ isAdvancingStep ? 'Approving...' : 'Confirm & Approve' }}</span>
              </button>
            </div>
          </div>
        </div>

        <!-- REVISION REQUEST MODAL OVERLAY -->
        <div
          v-if="isRevisionModalOpen"
          class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in duration-200"
        >
          <div class="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-200">
            <div class="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <div class="flex items-center gap-2">
                  <span class="px-2 py-0.5 bg-amber-100 text-amber-900 rounded font-extrabold text-[10px] uppercase">
                    Official Evaluator Notice
                  </span>
                  <span class="text-xs text-slate-500 font-semibold">
                    {{ activeTab === 'accomplishment' ? 'Phase 2: Accomplishment Report' : 'Phase 1: Detailed Design' }}
                  </span>
                </div>
                <h3 class="text-base font-extrabold text-slate-900 mt-1">
                  Request Document Revision
                </h3>
              </div>
              <button
                @click="isRevisionModalOpen = false"
                class="text-slate-400 hover:text-slate-700 p-1 rounded-lg transition-colors cursor-pointer"
              >
                <X class="w-5 h-5" />
              </button>
            </div>

            <div class="mt-4 space-y-3.5">
              <div class="p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs">
                <span class="text-slate-400 block text-[10px] uppercase font-semibold">Document Subject</span>
                <span class="font-extrabold text-slate-900 text-sm">{{ activity.programActivity || activity.title }}</span>
                <div class="text-[11px] text-slate-500 mt-0.5">Submitted by: {{ activity.proposedBy }} ({{ activity.orgId }})</div>
              </div>

              <div>
                <label class="block text-xs font-bold text-slate-700 mb-1.5">
                  Select Quick Revision Reason:
                </label>
                <div class="space-y-1.5">
                  <button
                    v-for="reason in presetRevisionReasons"
                    :key="reason"
                    @click="selectedPresetReason = reason"
                    class="w-full text-left p-2.5 rounded-xl text-xs transition-colors border cursor-pointer"
                    :class="selectedPresetReason === reason
                      ? 'bg-amber-50 border-amber-400 text-amber-950 font-semibold shadow-2xs'
                      : 'bg-slate-50/70 border-slate-200 text-slate-600 hover:bg-slate-100'"
                  >
                    {{ reason }}
                  </button>
                </div>
              </div>

              <div>
                <label class="block text-xs font-bold text-slate-700 mb-1">
                  Custom Revision Instructions for Student Officers:
                </label>
                <textarea
                  v-model="revisionComment"
                  rows="3"
                  placeholder="Provide specific notes, requirements, or documents needed for resubmission..."
                  class="w-full p-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500 focus:bg-white text-slate-900"
                />
              </div>
            </div>

            <div class="flex items-center justify-end gap-2.5 mt-5 pt-3 border-t border-slate-100">
              <button
                @click="isRevisionModalOpen = false"
                class="btn-secondary"
              >
                Cancel
              </button>
              <button
                @click="handleConfirmRevision"
                class="btn-warning"
              >
                <Send class="w-3.5 h-3.5" />
                <span>Send Revision Request</span>
              </button>
            </div>
          </div>
        </div>

        <!-- DEFER MODAL OVERLAY (Replaces Reject/Disapprove with Mandatory Reason) -->
        <div
          v-if="isDeferModalOpen"
          class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in duration-200"
        >
          <div class="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 animate-in zoom-in-95 duration-200">
            <div class="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <div class="flex items-center gap-2">
                  <span class="px-2 py-0.5 bg-amber-100 text-amber-900 rounded font-extrabold text-[10px] uppercase">
                    Workflow Action
                  </span>
                  <span class="text-xs text-slate-500 font-semibold">
                    {{ activeTab === 'accomplishment' ? 'Phase 2: Accomplishment Report' : 'Phase 1: Detailed Design' }}
                  </span>
                </div>
                <h3 class="text-base font-extrabold text-slate-900 mt-1">
                  Defer Activity Submission
                </h3>
              </div>
              <button
                @click="isDeferModalOpen = false"
                class="text-slate-400 hover:text-slate-700 p-1 rounded-lg transition-colors cursor-pointer"
              >
                <X class="w-5 h-5" />
              </button>
            </div>

            <div class="mt-4 space-y-3.5">
              <div class="p-3 bg-amber-50/70 rounded-xl border border-amber-200 text-xs text-amber-950">
                <span class="text-amber-700 block text-[10px] uppercase font-bold">Document Subject</span>
                <span class="font-extrabold text-slate-900 text-sm">{{ activity.programActivity || activity.title }}</span>
                <div class="text-[11px] text-slate-600 mt-0.5">Submitted by: {{ activity.proposedBy }} ({{ activity.orgId }})</div>
              </div>

              <p class="text-xs text-slate-600 leading-relaxed">
                Please provide the reason for deferring this activity. The status will become <strong>DEFERRED FOR REVISION</strong> and returned to the organization user for corrections. Previous history is preserved.
              </p>

              <div>
                <label class="block text-xs font-bold text-slate-700 mb-1.5">
                  Select Preset Deferral Reason:
                </label>
                <div class="space-y-1.5">
                  <button
                    v-for="reason in presetDeferReasons"
                    :key="reason"
                    @click="selectedDeferPreset = reason"
                    class="w-full text-left p-2.5 rounded-xl text-xs transition-colors border cursor-pointer"
                    :class="selectedDeferPreset === reason
                      ? 'bg-amber-50 border-amber-400 text-amber-950 font-semibold shadow-2xs'
                      : 'bg-slate-50/70 border-slate-200 text-slate-600 hover:bg-slate-100'"
                  >
                    {{ reason }}
                  </button>
                </div>
              </div>

              <div>
                <label class="block text-xs font-bold text-slate-700 mb-1">
                  Official Deferral Reason / Remarks (Mandatory):
                </label>
                <textarea
                  v-model="deferReason"
                  rows="3"
                  placeholder="e.g. Deferred for revision of the proposed budget and supporting documents."
                  class="w-full p-3 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500 focus:bg-white text-slate-900"
                />
              </div>
            </div>

            <div class="flex items-center justify-end gap-2.5 mt-5 pt-3 border-t border-slate-100">
              <button
                @click="isDeferModalOpen = false"
                class="btn-secondary"
              >
                Cancel
              </button>
              <button
                @click="handleConfirmDeferFromModal"
                :disabled="!deferReason.trim() && !selectedDeferPreset.trim()"
                class="btn-warning disabled:opacity-50"
              >
                <RotateCcw class="w-3.5 h-3.5" />
                <span>Confirm Deferral</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
