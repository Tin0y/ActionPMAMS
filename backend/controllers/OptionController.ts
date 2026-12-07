import { Router, Response } from 'express';
import { optionRepository } from '../repositories/OptionRepository';
import { organizationRepository } from '../repositories/OrganizationRepository';
import { ApiResponse } from '../entities/types';
import { SystemDropdownOption } from '../../src/types';
import { isSameOrg } from '../../src/utils/organizationUtils';
import {
  AuthenticatedRequest,
  requireAdmin,
  requireAuth
} from '../services/AuthService';
import { rejectImpersonationAttempt } from '../services/AuthorizationService';
import { recordAuditLog } from '../services/AuditService';

export const optionController = Router();

async function syncParentOrgSubOrgsFromOptions(parentIdentifier?: string): Promise<void> {
  const cleanParent = (parentIdentifier || '').trim();
  if (!cleanParent) return;
  const targetOrg = organizationRepository
    .findAll()
    .find(o => isSameOrg(o.id, cleanParent) || isSameOrg(o.acronym, cleanParent));
  if (!targetOrg) return;

  const activeSubOptions = optionRepository
    .getAll('sub_organization', true)
    .filter(opt => {
      const pId = String(opt.metadata?.parentOrgId || '').trim();
      const pAcr = String(opt.metadata?.parentOrgAcronym || '').trim();
      return (
        (pId && (isSameOrg(pId, targetOrg.id) || isSameOrg(pId, targetOrg.acronym))) ||
        (pAcr && (isSameOrg(pAcr, targetOrg.id) || isSameOrg(pAcr, targetOrg.acronym)))
      );
    });

  const dedupedSubOrgs: string[] = [];
  const seen = new Set<string>();
  for (const opt of activeSubOptions) {
    const val = (opt.value || opt.label || '').trim();
    if (!val) continue;
    const key = val.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      dedupedSubOrgs.push(val);
    }
  }

  try {
    await organizationRepository.save({
      ...targetOrg,
      subOrgs: dedupedSubOrgs
    });
  } catch (err: any) {
    console.warn('[OptionController] Failed to sync subOrgs back to organization:', err?.message);
  }
}

// Require authenticated session for all option endpoints
optionController.use(requireAuth);

// GET all options (supports filtering by category & activeOnly)
optionController.get('/', (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  const category = req.query.category as string | undefined;
  const activeOnly = req.query.activeOnly === 'true';
  const list = optionRepository.getAll(category, activeOnly);

  const response: ApiResponse<SystemDropdownOption[]> = {
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    message: `Retrieved ${list.length} dropdown options`,
    data: list
  };
  return res.status(200).json(response);
});

// GET option by ID
optionController.get('/:id', (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  const opt = optionRepository.getById(req.params.id);
  if (!opt) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Option "${req.params.id}" not found`,
      data: null
    });
  }

  const response: ApiResponse<SystemDropdownOption> = {
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    message: 'Option retrieved successfully',
    data: opt
  };
  return res.status(200).json(response);
});

// POST create option - Admin only
optionController.post('/', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  try {
    const body = req.body;
    if (!body.category || !body.label) {
      return res.status(400).json({
        timestamp: new Date().toISOString(),
        status: 400,
        success: false,
        message: 'Category and Label are required fields',
        data: null
      });
    }

    const created = await optionRepository.create({
      id: body.id || `opt_${body.category}_${Date.now().toString(36)}`,
      category: body.category,
      label: body.label.trim(),
      value: (body.value || body.label).trim(),
      description: body.description || '',
      order: body.order ? Number(body.order) : 0,
      isActive: body.isActive !== false,
      isSystemProtected: Boolean(body.isSystemProtected),
      metadata: body.metadata || {}
    });

    recordAuditLog({
      actor: req.authUser,
      action: 'OPTION_CREATE',
      entityType: 'system_option',
      entityId: created.id,
      details: { category: created.category, label: created.label },
      ipAddress: req.ip
    });

    if (created.category === 'sub_organization') {
      await syncParentOrgSubOrgsFromOptions(created.metadata?.parentOrgId || created.metadata?.parentOrgAcronym);
    }

    const response: ApiResponse<SystemDropdownOption> = {
      timestamp: new Date().toISOString(),
      status: 201,
      success: true,
      message: `Created dropdown option "${created.label}"`,
      data: created
    };
    return res.status(201).json(response);
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: `Error creating option: ${err.message}`,
      data: null
    });
  }
});

// PUT update option - Admin only
optionController.put('/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  try {
    const previousOption = optionRepository.getById(req.params.id);
    const updated = await optionRepository.update(req.params.id, req.body);
    if (!updated) {
      return res.status(404).json({
        timestamp: new Date().toISOString(),
        status: 404,
        success: false,
        message: `Option "${req.params.id}" not found`,
        data: null
      });
    }

    if (updated.category === 'sub_organization' || previousOption?.category === 'sub_organization') {
      const prevParent = previousOption?.metadata?.parentOrgId || previousOption?.metadata?.parentOrgAcronym;
      const nextParent = updated.metadata?.parentOrgId || updated.metadata?.parentOrgAcronym;
      if (prevParent) await syncParentOrgSubOrgsFromOptions(prevParent);
      if (nextParent && nextParent !== prevParent) await syncParentOrgSubOrgsFromOptions(nextParent);
    }

    recordAuditLog({
      actor: req.authUser,
      action: 'OPTION_UPDATE',
      entityType: 'system_option',
      entityId: updated.id,
      details: { category: updated.category, label: updated.label, isActive: updated.isActive },
      ipAddress: req.ip
    });

    const response: ApiResponse<SystemDropdownOption> = {
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: `Updated option "${updated.label}"`,
      data: updated
    };
    return res.status(200).json(response);
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: `Error updating option: ${err.message}`,
      data: null
    });
  }
});

// DELETE option - Admin only
optionController.delete('/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  try {
    const existingOpt = optionRepository.getById(req.params.id);
    const success = await optionRepository.delete(req.params.id);
    if (!success) {
      return res.status(404).json({
        timestamp: new Date().toISOString(),
        status: 404,
        success: false,
        message: `Option "${req.params.id}" not found`,
        data: null
      });
    }

    if (existingOpt?.category === 'sub_organization') {
      await syncParentOrgSubOrgsFromOptions(existingOpt.metadata?.parentOrgId || existingOpt.metadata?.parentOrgAcronym);
    }

    recordAuditLog({
      actor: req.authUser,
      action: 'OPTION_DELETE',
      entityType: 'system_option',
      entityId: req.params.id,
      ipAddress: req.ip
    });

    const response: ApiResponse<{ id: string }> = {
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: `Option "${req.params.id}" removed successfully`,
      data: { id: req.params.id }
    };
    return res.status(200).json(response);
  } catch (err: any) {
    return res.status(400).json({
      timestamp: new Date().toISOString(),
      status: 400,
      success: false,
      message: err.message,
      data: null
    });
  }
});

// POST reorder options - Admin only
optionController.post('/reorder', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  try {
    const { category, orderedIds } = req.body;
    if (!category || !Array.isArray(orderedIds)) {
      return res.status(400).json({
        timestamp: new Date().toISOString(),
        status: 400,
        success: false,
        message: 'category and orderedIds array are required',
        data: null
      });
    }

    await optionRepository.reorder(category, orderedIds);

    recordAuditLog({
      actor: req.authUser,
      action: 'OPTION_REORDER',
      entityType: 'system_option',
      entityId: category,
      details: { category, count: orderedIds.length },
      ipAddress: req.ip
    });

    const response: ApiResponse<{ category: string }> = {
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: `Reordered options for category "${category}"`,
      data: { category }
    };
    return res.status(200).json(response);
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: `Error reordering options: ${err.message}`,
      data: null
    });
  }
});
