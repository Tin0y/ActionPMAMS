import { Router, Response } from 'express';
import { activityRepository } from '../repositories/ActivityRepository';
import { actionPlanRepository } from '../repositories/ActionPlanRepository';
import { workflowService } from '../services/WorkflowService';
import { recordAuditLog } from '../services/AuditService';
import { emitSystemNotificationWithEmail } from './NotificationController';
import { ApiResponse, WorkflowAdvanceDTO, RevisionRequestDTO } from '../entities/types';
import { Activity } from '../../src/types';
import { isCollegeOrg } from '../../src/data/initialData';
import { isSameOrg } from '../../src/utils/organizationUtils';
import { isActionPlanActivityApproved } from '../../src/utils/activityVisibility';
import {
  detectDadVenueConflicts,
  detectActionPlanConflicts,
  checkVenueAvailability
} from '../../src/utils/conflictDetection';
import {
  AuthenticatedRequest,
  isAdminRole,
  normalizeOfficialRole,
  requireAdmin,
  requireAuth
} from '../services/AuthService';
import {
  canModifyOrgActivity,
  canViewOrgPrivateData,
  enforceGenericActivityWritePolicy,
  getActiveSessionRole,
  isUserTaggedInActivity,
  rejectImpersonationAttempt,
  sanitizeActivityForCrossOrgCalendar
} from '../services/AuthorizationService';

export const activityController = Router();

/**
 * POST /api/activities/check-conflict
 * Pre-flight conflict check for Action Plan creation and DAD submissions
 */
activityController.post('/check-conflict', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: false })) return;

  const { activity, designForm } = req.body || {};
  const allActs = activityRepository.findAll();
  let conflicts: any[] = [];
  if (designForm) {
    conflicts = detectDadVenueConflicts(
      designForm,
      activity?.id || '',
      activity?.orgId || req.authUser?.orgId || '',
      allActs
    );
  } else if (activity) {
    conflicts = detectActionPlanConflicts(activity, allActs);
  }
  return res.status(200).json({
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    data: conflicts
  });
});

/**
 * GET /api/activities/venues/availability
 * Retrieves venue schedule breakdown and availability status
 */
activityController.get('/venues/availability', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: false })) return;

  const { venue, date, timeRange } = req.query;
  const allActs = activityRepository.findAll();
  const result = checkVenueAvailability(
    typeof venue === 'string' ? venue : '',
    typeof date === 'string' ? date : '',
    allActs,
    typeof timeRange === 'string' ? timeRange : undefined
  );
  return res.status(200).json({
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    data: result
  });
});

/**
 * GET /api/activities
 * Returns activities with server-enforced organization isolation:
 * - Cross-org ?orgId= query requests from unauthorized callers are rejected with 403 Forbidden.
 * - Cross-org items returned in global calendar views have restricted internal forms/decisions redacted.
 */
activityController.get('/', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: false })) return;

  const { orgId, fiscalYear, status } = req.query;
  const caller = req.authUser!;

  if (typeof orgId === 'string' && orgId.trim() && orgId.trim().toUpperCase() !== 'ALL') {
    if (!canViewOrgPrivateData(caller, orgId.trim())) {
      return res.status(403).json({
        timestamp: new Date().toISOString(),
        status: 403,
        success: false,
        code: 'CROSS_ORG_FORBIDDEN',
        message: `Forbidden: You are not authorized to access internal activity records for organization "${orgId}".`
      });
    }
  }

  const rawActivities = activityRepository.findAll({
    orgId: typeof orgId === 'string' ? orgId : undefined,
    fiscalYear: typeof fiscalYear === 'string' ? fiscalYear : undefined,
    status: typeof status === 'string' ? status : undefined
  });

  const scopedActivities = rawActivities.map(act =>
    canViewOrgPrivateData(caller, act.orgId) || isUserTaggedInActivity(caller, act)
      ? act
      : sanitizeActivityForCrossOrgCalendar(act)
  );

  const response: ApiResponse<Activity[]> = {
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    message: `Retrieved ${scopedActivities.length} activities`,
    data: scopedActivities
  };
  return res.status(200).json(response);
});

/**
 * POST /api/activities/batch-save
 * Batch create, update, and remove deleted draft activities for an authorized organization
 */
activityController.post('/batch-save', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: false })) return;

  try {
    const rawBody = req.body;
    const list = Array.isArray(rawBody)
      ? (rawBody as Activity[])
      : (Array.isArray(rawBody?.activities) ? (rawBody.activities as Activity[]) : null);

    if (!Array.isArray(list)) {
      return res.status(400).json({
        timestamp: new Date().toISOString(),
        status: 400,
        success: false,
        message: 'Expected an array of activities'
      });
    }

    const deletedIds: string[] =
      !Array.isArray(rawBody) && Array.isArray(rawBody?.deletedIds)
        ? Array.from(
            new Set(
              rawBody.deletedIds.filter(
                (id: unknown): id is string => typeof id === 'string' && Boolean(id.trim())
              )
            )
          )
        : [];

    const caller = req.authUser!;
    const validatedList: Activity[] = [];
    const preservedLockedList: Activity[] = [];

    for (const item of list) {
      const existing = item?.id ? activityRepository.findById(item.id) : undefined;
      const check = enforceGenericActivityWritePolicy(caller, item || {}, existing);
      if (!check.ok) {
        // Action Plan Editor includes already-locked approved/rejected rows unchanged in batch saves;
        // preserve them untouched instead of failing the entire batch save.
        if (existing && check.code === 'LOCKED_ACTIVITY' && canModifyOrgActivity(caller, existing.orgId)) {
          preservedLockedList.push(existing);
          continue;
        }
        return res.status(check.status).json({
          timestamp: new Date().toISOString(),
          status: check.status,
          success: false,
          code: check.code,
          message: check.message
        });
      }
      validatedList.push(check.activity);
    }

    const deletableIds: string[] = [];
    for (const delId of deletedIds) {
      const existing = activityRepository.findById(delId);
      if (!existing) continue;
      if (!canModifyOrgActivity(caller, existing.orgId)) {
        return res.status(403).json({
          timestamp: new Date().toISOString(),
          status: 403,
          success: false,
          code: 'CROSS_ORG_FORBIDDEN',
          message: `Forbidden: You are not authorized to delete activity "${delId}" belonging to ${existing.orgId}.`
        });
      }
      if (isActionPlanActivityApproved(existing)) {
        return res.status(403).json({
          timestamp: new Date().toISOString(),
          status: 403,
          success: false,
          code: 'APPROVED_ACTIVITY_LOCKED',
          message: `Forbidden: Approved activity "${existing.title}" is locked and cannot be deleted.`
        });
      }
      deletableIds.push(delId);
    }

    for (const delId of deletableIds) {
      await activityRepository.deleteById(delId);
    }

    const savedList =
      validatedList.length > 0 ? await activityRepository.batchSave(validatedList, caller.id) : [];
    const combinedList = [...preservedLockedList, ...savedList];
    actionPlanRepository.loadFromDatabase().catch(() => {});
    recordAuditLog({
      actor: caller,
      action: 'ACTIVITY_BATCH_SAVE',
      entityType: 'activity',
      entityId: caller.orgId || 'BATCH',
      details: {
        count: savedList.length,
        ids: savedList.map(a => a.id),
        deletedIds: deletableIds
      },
      ipAddress: req.ip
    });

    const batchOrg = combinedList[0]?.orgId || caller.orgId || 'Organization';
    void emitSystemNotificationWithEmail({
      type: 'SYSTEM',
      title: `Action Plan Updated (${batchOrg})`,
      message: `${caller.name} (${caller.activeRole || caller.role}) saved ${savedList.length} action plan ${savedList.length === 1 ? 'activity' : 'activities'}${deletableIds.length > 0 ? ` and removed ${deletableIds.length}` : ''} for ${batchOrg}.`,
      activityId: combinedList[0]?.id,
      activityTitle: `${batchOrg} Action Plan (${combinedList.length} ${combinedList.length === 1 ? 'activity' : 'activities'})`,
      stageName: 'Action Plan Editor',
      actorName: caller.name,
      actorRole: caller.activeRole || caller.role,
      targetOrgId: batchOrg,
      targetRole: 'ROLE_ADMIN'
    });

    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: `Successfully saved ${savedList.length} activities.`,
      data: combinedList,
      deletedIds: deletableIds
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err.message || 'Failed to batch save activities'
    });
  }
});

/**
 * POST /api/activities/confirm-plan
 * Finalizes and confirms all decided (Approved / Rejected) activities for an authorized organization & fiscal year
 */
activityController.post('/confirm-plan', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: false })) return;

  try {
    const caller = req.authUser!;
    const { orgId, fiscalYear } = req.body || {};
    if (!orgId) {
      return res.status(400).json({ success: false, message: 'Missing organization identifier (orgId)' });
    }

    // Role isolation: Only authorized officers of that org (primary or additional) or SysAd can confirm
    if (!canModifyOrgActivity(caller, orgId)) {
      return res.status(403).json({
        timestamp: new Date().toISOString(),
        status: 403,
        success: false,
        message: `Forbidden: You are not authorized to confirm Action Plan for organization ${orgId}.`
      });
    }

    const allActs = activityRepository.findAll();
    const fyDigits = fiscalYear ? String(fiscalYear).replace(/\D/g, '') : '';
    const targetActs = allActs.filter(a => {
      const matchOrg = isSameOrg(a.orgId, orgId);
      if (!matchOrg) return false;
      if (!fyDigits || fiscalYear === 'ALL') return true;
      const actFyDigits = (a.fiscalYear || '').replace(/\D/g, '');
      return actFyDigits === fyDigits;
    });

    let approvedCount = 0;
    let rejectedCount = 0;
    let draftCount = 0;
    let totalApprovedBudget = 0;

    const updatedList: Activity[] = [];
    const timestamp = new Date().toISOString();

    for (const act of targetActs) {
      const isRejected =
        act.actionPlanStatus === 'Rejected' ||
        act.actionPlanDecision === 'Rejected' ||
        act.status === 'Rejected' ||
        act.approvalStatus === 'Rejected';
      const isApproved =
        !isRejected &&
        (act.actionPlanStatus === 'Approved' ||
          act.actionPlanDecision === 'Approved' ||
          act.status === 'Approved' ||
          act.approvalStatus === 'Fully Approved');

      if (isApproved) {
        approvedCount++;
        totalApprovedBudget += Number(act.budget || 0);
        const dadDone = Boolean(act.designForm?.isCompleted);
        const stage1Label = isCollegeOrg(act.orgId)
          ? 'Stage 1: College Organization Submission'
          : 'Stage 1: Organization Submission';

        const updated: Activity = {
          ...act,
          status: dadDone ? act.status : 'Draft',
          approvalStatus: dadDone ? (act.approvalStatus || 'Pending Review') : 'Draft',
          workflowStatus: dadDone ? (act.workflowStatus || 'IN_PROGRESS') : 'DRAFT',
          approvalStage: dadDone ? act.approvalStage : stage1Label,
          approvalStageIndex: dadDone ? (act.approvalStageIndex || 2) : 1,
          actionPlanStatus: 'Approved',
          actionPlanDecision: 'Approved',
          isActionPlanItem: true,
          source: 'ACTION_PLAN',
          isPlanConfirmed: true,
          confirmedBy: caller.name,
          confirmedAt: timestamp
        };
        await activityRepository.save(updated, caller.id);
        updatedList.push(updated);
      } else if (isRejected) {
        rejectedCount++;
        const updated: Activity = {
          ...act,
          status: 'Rejected',
          approvalStatus: 'Rejected',
          workflowStatus: 'REJECTED',
          actionPlanStatus: 'Rejected',
          actionPlanDecision: 'Rejected',
          isActionPlanItem: true,
          source: 'ACTION_PLAN',
          isPlanConfirmed: true,
          confirmedBy: caller.name,
          confirmedAt: timestamp,
          rejectionRemarks: act.rejectionRemarks || 'Rejected by Organization'
        };
        await activityRepository.save(updated, caller.id);
        updatedList.push(updated);
      } else {
        draftCount++;
        updatedList.push(act);
      }
    }

    actionPlanRepository.loadFromDatabase().catch(() => {});
    recordAuditLog({
      actor: caller,
      action: 'ACTION_PLAN_CONFIRM',
      entityType: 'action_plan',
      entityId: `${orgId}_${fiscalYear || 'ALL'}`,
      details: { approvedCount, rejectedCount, draftCount, totalApprovedBudget },
      ipAddress: req.ip
    });

    void emitSystemNotificationWithEmail({
      type: 'APPROVAL',
      title: `Action Plan Finalized (${orgId})`,
      message: `${caller.name} (${caller.activeRole || caller.role}) finalized the ${fiscalYear || 'current'} Action Plan for ${orgId}: ${approvedCount} approved, ${rejectedCount} rejected.`,
      activityTitle: `${orgId} ${fiscalYear || ''} Action Plan`.trim(),
      stageName: 'Action Plan Confirmation',
      actorName: caller.name,
      actorRole: caller.activeRole || caller.role,
      targetOrgId: orgId,
      targetRole: 'ROLE_ADMIN'
    });

    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: `Action plan confirmed successfully. ${approvedCount} activities approved, ${rejectedCount} rejected.`,
      data: {
        orgId,
        fiscalYear,
        approvedCount,
        rejectedCount,
        draftCount,
        totalApprovedBudget,
        activities: updatedList
      }
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err.message || 'Failed to confirm action plan'
    });
  }
});

/**
 * POST /api/activities/reset-stage-one
 * Administrative reset endpoint (strictly System Administrator active role)
 */
activityController.post('/reset-stage-one', requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  const resetList = activityRepository.resetAllToStageOne();
  return res.status(200).json({
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    message: 'All activities successfully reset to Stage 1.',
    data: resetList
  });
});

/**
 * GET /api/activities/:id
 * Returns full activity details ONLY to callers authorized for the activity's organization
 */
activityController.get('/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: false })) return;

  const activity = activityRepository.findById(req.params.id);
  if (!activity) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Activity with id "${req.params.id}" not found`
    });
  }

  if (!canViewOrgPrivateData(req.authUser, activity.orgId) && !isUserTaggedInActivity(req.authUser, activity)) {
    return res.status(403).json({
      timestamp: new Date().toISOString(),
      status: 403,
      success: false,
      code: 'CROSS_ORG_FORBIDDEN',
      message: `Forbidden: You do not have permission to view restricted internal details of ${activity.orgId} activities.`
    });
  }

  const response: ApiResponse<Activity> = {
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    message: 'Activity retrieved successfully',
    data: activity
  };
  return res.status(200).json(response);
});

/**
 * POST /api/activities
 * Creates a new activity (or updates an existing own-org activity) with strict org & workflow isolation
 */
activityController.post('/', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  try {
    const rawBody = (req.body || {}) as Partial<Activity>;
    const existing = rawBody.id ? activityRepository.findById(rawBody.id) : undefined;

    if (!existing && (!rawBody.title || !String(rawBody.title).trim())) {
      return res.status(400).json({
        timestamp: new Date().toISOString(),
        status: 400,
        success: false,
        message: 'Validation failed: Activity title is required.'
      });
    }

    const check = enforceGenericActivityWritePolicy(req.authUser!, rawBody, existing);
    if (!check.ok) {
      return res.status(check.status).json({
        timestamp: new Date().toISOString(),
        status: check.status,
        success: false,
        code: check.code,
        message: check.message
      });
    }

    const toSave = check.activity;
    const allActsForPost = activityRepository.findAll();
    const isDadActivePost = Boolean(toSave.designForm?.isCompleted);
    const callerIsAdmin = isAdminRole(getActiveSessionRole(req.authUser));
    const hasAdminOverridePost =
      callerIsAdmin &&
      Boolean((toSave.designForm as any)?.adminOverride?.isOverridden || (toSave as any)?.adminOverrideReason);

    if (isDadActivePost && !hasAdminOverridePost) {
      const dadConflicts = detectDadVenueConflicts(
        toSave.designForm!,
        toSave.id || '',
        toSave.orgId,
        allActsForPost
      );
      if (dadConflicts.length > 0) {
        return res.status(409).json({
          timestamp: new Date().toISOString(),
          status: 409,
          success: false,
          message: `Venue Scheduling Conflict: The selected venue is already requested by ${dadConflicts[0].conflictingOrgId} during your proposed implementation schedule.`,
          conflict: dadConflicts[0],
          conflicts: dadConflicts
        });
      }
    }

    const saved = await activityRepository.save(toSave, req.authUser!.id);
    actionPlanRepository.loadFromDatabase().catch(() => {});
    recordAuditLog({
      actor: req.authUser,
      action: existing ? 'ACTIVITY_UPDATE' : 'ACTIVITY_CREATE',
      entityType: 'activity',
      entityId: saved.id,
      details: { title: saved.title, orgId: saved.orgId, status: saved.status, approvalStage: saved.approvalStage },
      ipAddress: req.ip
    });

    void emitSystemNotificationWithEmail({
      type: 'SYSTEM',
      title: existing ? `Activity Updated: ${saved.title}` : `New Activity Added: ${saved.title}`,
      message: `${req.authUser!.name} (${req.authUser!.activeRole || req.authUser!.role}) ${existing ? 'updated' : 'added'} "${saved.title}" under ${saved.orgId}.`,
      activityId: saved.id,
      activityTitle: saved.title,
      stageName: saved.approvalStage || 'Action Plan Management',
      actorName: req.authUser!.name,
      actorRole: req.authUser!.activeRole || req.authUser!.role,
      targetOrgId: saved.orgId,
      targetRole: 'ROLE_ADMIN'
    });

    const statusCode = existing ? 200 : 201;
    return res.status(statusCode).json({
      timestamp: new Date().toISOString(),
      status: statusCode,
      success: true,
      message: existing
        ? `Activity "${saved.title}" updated successfully.`
        : `Activity "${saved.title}" created successfully.`,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to save activity to database.'
    });
  }
});

/**
 * PUT /api/activities/:id
 * Updates an existing activity without permitting cross-org edits or approval state tampering
 */
activityController.put('/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  try {
    const existing = activityRepository.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({
        timestamp: new Date().toISOString(),
        status: 404,
        success: false,
        message: `Activity ${req.params.id} not found.`
      });
    }

    const check = enforceGenericActivityWritePolicy(req.authUser!, req.body || {}, existing);
    if (!check.ok) {
      return res.status(check.status).json({
        timestamp: new Date().toISOString(),
        status: check.status,
        success: false,
        code: check.code,
        message: check.message
      });
    }

    const toSave = check.activity;
    const allActsForPut = activityRepository.findAll();
    const isDadActivePut = Boolean(toSave.designForm?.isCompleted);
    const callerIsAdmin = isAdminRole(getActiveSessionRole(req.authUser));
    const hasAdminOverridePut =
      callerIsAdmin &&
      Boolean((toSave.designForm as any)?.adminOverride?.isOverridden || (req.body as any)?.adminOverrideReason);

    if (isDadActivePut && !hasAdminOverridePut) {
      const dadConflicts = detectDadVenueConflicts(
        toSave.designForm!,
        req.params.id,
        toSave.orgId,
        allActsForPut
      );
      if (dadConflicts.length > 0) {
        return res.status(409).json({
          timestamp: new Date().toISOString(),
          status: 409,
          success: false,
          message: `Venue Scheduling Conflict: The selected venue is already requested by ${dadConflicts[0].conflictingOrgId} during your proposed implementation schedule.`,
          conflict: dadConflicts[0],
          conflicts: dadConflicts
        });
      }
    }

    const updated = await activityRepository.save(toSave, req.authUser!.id);
    actionPlanRepository.loadFromDatabase().catch(() => {});
    recordAuditLog({
      actor: req.authUser,
      action: 'ACTIVITY_UPDATE',
      entityType: 'activity',
      entityId: updated.id,
      details: { title: updated.title, status: updated.status, approvalStage: updated.approvalStage },
      ipAddress: req.ip
    });

    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: 'Activity updated successfully',
      data: updated
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to update activity in database.'
    });
  }
});

/**
 * DELETE /api/activities/:id
 * Deletes an activity (only owning Organization Officer for unapproved records, or System Administrator)
 */
activityController.delete('/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  const existing = activityRepository.findById(req.params.id);
  if (!existing) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Activity ${req.params.id} not found.`
    });
  }

  const caller = req.authUser!;
  if (!canModifyOrgActivity(caller, existing.orgId)) {
    return res.status(403).json({
      timestamp: new Date().toISOString(),
      status: 403,
      success: false,
      code: 'CROSS_ORG_FORBIDDEN',
      message: `Forbidden: You do not have permission to delete activities belonging to ${existing.orgId}.`
    });
  }

  const callerIsAdmin = isAdminRole(getActiveSessionRole(caller));
  if (
    !callerIsAdmin &&
    (existing.status === 'Approved' ||
      existing.approvalStatus === 'Fully Approved' ||
      existing.workflowStatus === 'COMPLETED')
  ) {
    return res.status(403).json({
      timestamp: new Date().toISOString(),
      status: 403,
      success: false,
      code: 'LOCKED_ACTIVITY',
      message: 'Forbidden: Approved activities cannot be deleted by organization officers.'
    });
  }

  try {
    await activityRepository.deleteById(req.params.id);
    actionPlanRepository.loadFromDatabase().catch(() => {});
    recordAuditLog({
      actor: caller,
      action: 'ACTIVITY_DELETE',
      entityType: 'activity',
      entityId: req.params.id,
      details: { title: existing.title, orgId: existing.orgId },
      ipAddress: req.ip
    });

    void emitSystemNotificationWithEmail({
      type: 'SYSTEM',
      title: `Activity Deleted: ${existing.title}`,
      message: `${caller.name} (${caller.activeRole || caller.role}) deleted "${existing.title}" (${req.params.id}) from ${existing.orgId}.`,
      activityId: req.params.id,
      activityTitle: existing.title,
      stageName: 'Action Plan Management',
      actorName: caller.name,
      actorRole: caller.activeRole || caller.role,
      targetOrgId: existing.orgId,
      targetRole: 'ROLE_ADMIN'
    });

    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: `Activity "${req.params.id}" deleted successfully.`
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to delete activity from database.'
    });
  }
});

/**
 * POST /api/activities/:id/approve
 * Approves an activity at its current stage using the server-authenticated actor
 */
activityController.post('/:id/approve', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: true, checkBodyRole: true })) return;

  const activity = activityRepository.findById(req.params.id);
  if (!activity) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Activity ${req.params.id} not found.`
    });
  }

  const remarks = typeof req.body?.remarks === 'string' ? req.body.remarks : undefined;
  const result = workflowService.approveActivity(activity, req.authUser!, remarks);
  if (!result.success || !result.updatedActivity) {
    return res.status(result.statusCode).json({
      timestamp: new Date().toISOString(),
      status: result.statusCode,
      success: false,
      message: result.message
    });
  }

  try {
    const saved = await activityRepository.save(result.updatedActivity, req.authUser!.id);
    actionPlanRepository.loadFromDatabase().catch(() => {});
    recordAuditLog({
      actor: req.authUser,
      action: 'WORKFLOW_APPROVE',
      entityType: 'activity',
      entityId: saved.id,
      details: { approvalStage: saved.approvalStage, status: saved.status, remarks },
      ipAddress: req.ip
    });
    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: result.message,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to save approval decision.'
    });
  }
});

/**
 * POST /api/activities/:id/reject
 * Issues final rejection with mandatory remarks using the server-authenticated actor
 */
activityController.post('/:id/reject', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: true, checkBodyRole: true })) return;

  const activity = activityRepository.findById(req.params.id);
  if (!activity) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Activity ${req.params.id} not found.`
    });
  }

  const { remarks, stageId } = req.body || {};
  if (!remarks || !String(remarks).trim()) {
    return res.status(400).json({
      timestamp: new Date().toISOString(),
      status: 400,
      success: false,
      message: 'A mandatory remark/reason explaining the final rejection is required under institutional policy.'
    });
  }

  const result = workflowService.rejectActivity(activity, req.authUser!, String(remarks), stageId);
  if (!result.success || !result.updatedActivity) {
    return res.status(result.statusCode).json({
      timestamp: new Date().toISOString(),
      status: result.statusCode,
      success: false,
      message: result.message
    });
  }

  try {
    const saved = await activityRepository.save(result.updatedActivity, req.authUser!.id);
    actionPlanRepository.loadFromDatabase().catch(() => {});
    recordAuditLog({
      actor: req.authUser,
      action: 'WORKFLOW_REJECT',
      entityType: 'activity',
      entityId: saved.id,
      details: { remarks: String(remarks), stageId },
      ipAddress: req.ip
    });
    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: result.message,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to save rejection.'
    });
  }
});

/**
 * POST /api/activities/:id/draft
 * Sets an activity status back to Draft by authorized organization officer
 */
activityController.post('/:id/draft', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: true, checkBodyRole: true })) return;

  const activity = activityRepository.findById(req.params.id);
  if (!activity) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Activity ${req.params.id} not found.`
    });
  }

  const result = workflowService.setToDraft(activity, req.authUser!);
  if (!result.success || !result.updatedActivity) {
    return res.status(result.statusCode).json({
      timestamp: new Date().toISOString(),
      status: result.statusCode,
      success: false,
      message: result.message
    });
  }

  try {
    const saved = await activityRepository.save(result.updatedActivity, req.authUser!.id);
    recordAuditLog({
      actor: req.authUser,
      action: 'ACTIVITY_SET_DRAFT',
      entityType: 'activity',
      entityId: saved.id,
      ipAddress: req.ip
    });
    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: result.message,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to set activity to Draft.'
    });
  }
});

/**
 * POST /api/activities/:id/advance
 * Advances workflow stage strictly for the designated approver at the current stage
 */
activityController.post('/:id/advance', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: true, checkBodyRole: true })) return;

  const activity = activityRepository.findById(req.params.id);
  if (!activity) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Activity ${req.params.id} not found.`
    });
  }

  const payload = (req.body || {}) as WorkflowAdvanceDTO;
  const result = workflowService.advanceStep(activity, req.authUser!, payload.stepId, payload.remarks);
  if (!result.success || !result.updatedActivity) {
    return res.status(result.statusCode).json({
      timestamp: new Date().toISOString(),
      status: result.statusCode,
      success: false,
      message: result.message
    });
  }

  try {
    const saved = await activityRepository.save(result.updatedActivity, req.authUser!.id);
    recordAuditLog({
      actor: req.authUser,
      action: 'WORKFLOW_ADVANCE',
      entityType: 'activity',
      entityId: saved.id,
      details: { stepId: payload.stepId, remarks: payload.remarks, approvalStage: saved.approvalStage },
      ipAddress: req.ip
    });
    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: result.message,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to advance workflow stage.'
    });
  }
});

/**
 * POST /api/activities/:id/defer
 * Defers an activity at its active stage with mandatory remarks
 */
activityController.post('/:id/defer', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: true, checkBodyRole: true })) return;

  const activity = activityRepository.findById(req.params.id);
  if (!activity) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Activity ${req.params.id} not found.`
    });
  }

  const { reason, stageId } = req.body || {};
  const result = workflowService.deferActivity(activity, req.authUser!, String(reason || ''), stageId);
  if (!result.success || !result.updatedActivity) {
    return res.status(result.statusCode).json({
      timestamp: new Date().toISOString(),
      status: result.statusCode,
      success: false,
      message: result.message
    });
  }

  try {
    const saved = await activityRepository.save(result.updatedActivity, req.authUser!.id);
    recordAuditLog({
      actor: req.authUser,
      action: 'WORKFLOW_DEFER',
      entityType: 'activity',
      entityId: saved.id,
      details: { reason: String(reason || ''), stageId },
      ipAddress: req.ip
    });
    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: result.message,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to defer activity.'
    });
  }
});

/**
 * POST /api/activities/:id/resubmit
 * Allows owning Organization Officer to resubmit a deferred activity after revision
 */
activityController.post('/:id/resubmit', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: true, checkBodyRole: true })) return;

  const activity = activityRepository.findById(req.params.id);
  if (!activity) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Activity ${req.params.id} not found.`
    });
  }

  const notes = typeof req.body?.notes === 'string' ? req.body.notes : undefined;
  const result = workflowService.resubmitActivity(activity, req.authUser!, notes);
  if (!result.success || !result.updatedActivity) {
    return res.status(result.statusCode).json({
      timestamp: new Date().toISOString(),
      status: result.statusCode,
      success: false,
      message: result.message
    });
  }

  try {
    const saved = await activityRepository.save(result.updatedActivity, req.authUser!.id);
    recordAuditLog({
      actor: req.authUser,
      action: 'WORKFLOW_RESUBMIT',
      entityType: 'activity',
      entityId: saved.id,
      details: { notes },
      ipAddress: req.ip
    });
    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: result.message,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to resubmit activity.'
    });
  }
});

/**
 * POST /api/activities/:id/external-clearance
 * Confirms clearance strictly through the designated stage approver
 */
activityController.post('/:id/external-clearance', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: true, checkBodyRole: true })) return;

  const activity = activityRepository.findById(req.params.id);
  if (!activity) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Activity ${req.params.id} not found.`
    });
  }

  const result = workflowService.confirmExternalClearance(activity, req.authUser!);
  if (!result.success || !result.updatedActivity) {
    return res.status(result.statusCode).json({
      timestamp: new Date().toISOString(),
      status: result.statusCode,
      success: false,
      message: result.message
    });
  }

  try {
    const saved = await activityRepository.save(result.updatedActivity, req.authUser!.id);
    recordAuditLog({
      actor: req.authUser,
      action: 'WORKFLOW_EXTERNAL_CLEARANCE',
      entityType: 'activity',
      entityId: saved.id,
      ipAddress: req.ip
    });
    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: result.message,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to confirm clearance.'
    });
  }
});

/**
 * POST /api/activities/:id/revision
 * Requests revision (defers activity) strictly for the designated stage approver
 */
activityController.post('/:id/revision', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res, { checkBodyUserId: true, checkBodyRole: true })) return;

  const activity = activityRepository.findById(req.params.id);
  if (!activity) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Activity ${req.params.id} not found.`
    });
  }

  const payload = (req.body || {}) as RevisionRequestDTO;
  const result = workflowService.requestRevision(activity, req.authUser!, payload.reason || '');
  if (!result.success || !result.updatedActivity) {
    return res.status(result.statusCode).json({
      timestamp: new Date().toISOString(),
      status: result.statusCode,
      success: false,
      message: result.message
    });
  }

  try {
    const saved = await activityRepository.save(result.updatedActivity, req.authUser!.id);
    recordAuditLog({
      actor: req.authUser,
      action: 'WORKFLOW_REQUEST_REVISION',
      entityType: 'activity',
      entityId: saved.id,
      details: { reason: payload.reason || '' },
      ipAddress: req.ip
    });
    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: result.message,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to save revision request.'
    });
  }
});
