import { Router, Request, Response } from 'express';
import { organizationRepository } from '../repositories/OrganizationRepository';
import { userRepository } from '../repositories/UserRepository';
import { ApiResponse } from '../entities/types';
import { StudentOrganization, OrganizationMember, UserAccount } from '../../src/types';
import { getAccountDisplayRole, isSameOrg } from '../../src/utils/organizationUtils';
import { isCollegeOrg } from '../../src/data/initialData';
import {
  AuthenticatedRequest,
  requireAdmin,
  requireAuth
} from '../services/AuthService';
import {
  canViewOrgPrivateData,
  rejectImpersonationAttempt
} from '../services/AuthorizationService';
import { recordAuditLog } from '../services/AuditService';
import { emitSystemNotificationWithEmail } from './NotificationController';

export const organizationController = Router();

function matchesOrgAffiliation(org: StudentOrganization, candidateOrgId?: string, candidateActualOrg?: string, candidateParentOrg?: string): boolean {
  return (
    isSameOrg(candidateOrgId, org.id) ||
    isSameOrg(candidateOrgId, org.acronym) ||
    isSameOrg(candidateActualOrg, org.id) ||
    isSameOrg(candidateActualOrg, org.acronym) ||
    isSameOrg(candidateParentOrg, org.id) ||
    isSameOrg(candidateParentOrg, org.acronym)
  );
}

function getAllUserOrgEntries(u: UserAccount): Array<{
  orgId?: string;
  actualOrg?: string;
  parentOrg?: string;
  collegeId?: string;
  role: string;
  displayRole: string;
  selectedRole?: string;
}> {
  const entries: Array<{
    orgId?: string;
    actualOrg?: string;
    parentOrg?: string;
    collegeId?: string;
    role: string;
    displayRole: string;
    selectedRole?: string;
  }> = [
    {
      orgId: u.orgId,
      actualOrg: u.actualOrg,
      parentOrg: u.parentOrg,
      collegeId: u.collegeId,
      role: String(u.role || ''),
      displayRole: getAccountDisplayRole(u),
      selectedRole: u.selectedRole
    }
  ];

  if (Array.isArray(u.additionalOrganizations)) {
    for (const add of u.additionalOrganizations) {
      if (!add) continue;
      entries.push({
        orgId: add.orgId,
        actualOrg: add.actualOrg,
        parentOrg: add.parentOrg,
        collegeId: add.collegeId,
        role: String(add.systemRole || 'ROLE_ORGANIZATION'),
        displayRole: add.displayRole || add.customRole || add.selectedRole || 'Officer',
        selectedRole: add.selectedRole
      });
    }
  }
  return entries;
}

function resolvePresidentFromUsers(org: StudentOrganization): string {
  const users = userRepository.findAll();
  const match = users.find((u) => {
    if (u.isActive === false) return false;
    return getAllUserOrgEntries(u).some((entry) => {
      if (!matchesOrgAffiliation(org, entry.orgId, entry.actualOrg, entry.parentOrg)) return false;
      const roleText = `${entry.displayRole} ${entry.selectedRole || ''} ${entry.role}`.toLowerCase();
      return roleText.includes('president') && !roleText.includes('vice');
    });
  });

  return match?.name?.trim() || '';
}

function resolveAdviserFromUsers(org: StudentOrganization): string {
  const users = userRepository.findAll();
  const match = users.find((u) => {
    if (u.isActive === false) return false;
    return getAllUserOrgEntries(u).some((entry) => {
      if (!matchesOrgAffiliation(org, entry.orgId, entry.actualOrg, entry.parentOrg)) return false;
      const roleUpper = entry.role.toUpperCase();
      const roleText = `${entry.displayRole} ${entry.selectedRole || ''} ${entry.role}`.toLowerCase();
      return roleUpper === 'ROLE_ADVISER' || roleText.includes('adviser') || roleText.includes('advisor');
    });
  });

  return match?.name?.trim() || '';
}

function resolveDeanFromUsers(org: StudentOrganization): string {
  if (!isCollegeOrg(org.id) && !isCollegeOrg(org.acronym)) return '';
  const users = userRepository.findAll();
  const match = users.find((u) => {
    if (u.isActive === false) return false;
    return getAllUserOrgEntries(u).some((entry) => {
      const roleUpper = entry.role.toUpperCase();
      const roleText = `${entry.displayRole} ${entry.selectedRole || ''} ${entry.role}`.toLowerCase();
      const isDean = roleUpper === 'ROLE_DEAN' || roleText.includes('dean');
      if (!isDean) return false;
      if (matchesOrgAffiliation(org, entry.orgId, entry.actualOrg, entry.parentOrg)) return true;
      if (entry.collegeId && (isSameOrg(entry.collegeId, org.id) || isSameOrg(entry.collegeId, org.acronym))) {
        return true;
      }
      // Fallback: displayRole like "CESS Dean" or "CBIT Dean"
      const orgIdLower = (org.id || '').toLowerCase();
      if (orgIdLower && roleText.includes(orgIdLower)) return true;
      return false;
    });
  });

  return match?.name?.trim() || '';
}

function mergeAccountMembersIntoOrg(org: StudentOrganization): StudentOrganization {
  const existing: OrganizationMember[] = Array.isArray(org.membersList) ? [...org.membersList] : [];
  const users = userRepository.findAll();

  for (const u of users) {
    if (u.isActive === false) continue;

    const matchingEntry = getAllUserOrgEntries(u).find((entry) => {
      const entryRoleUpper = entry.role.toUpperCase();
      if (['ROLE_ADMIN', 'ROLE_OSD', 'ROLE_OVCSAS', 'ROLE_DEAN', 'ROLE_ADVISER'].includes(entryRoleUpper)) {
        return false;
      }
      return matchesOrgAffiliation(org, entry.orgId, entry.actualOrg, entry.parentOrg);
    });

    if (!matchingEntry) continue;

    const fullName = (u.name || `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || '').trim();
    const emailLower = (u.email || '').trim().toLowerCase();
    const nameLower = fullName.toLowerCase();
    const alreadyExists = existing.some((m) => {
      const mEmail = (m.email || '').trim().toLowerCase();
      const mName = (m.fullName || `${m.firstName || ''} ${m.lastName || ''}`.trim()).toLowerCase();
      return (emailLower && mEmail === emailLower) || (nameLower && mName === nameLower) || m.id === `acc-${u.id}`;
    });

    if (!alreadyExists && fullName) {
      existing.push({
        id: `acc-${u.id}`,
        firstName: u.firstName || fullName.split(' ')[0] || '',
        lastName: u.lastName || fullName.split(' ').slice(1).join(' ') || '',
        fullName,
        email: u.email,
        role: matchingEntry.displayRole
      });
    }
  }

  return {
    ...org,
    president: resolvePresidentFromUsers(org),
    facultyAdviser: resolveAdviserFromUsers(org) || org.facultyAdviser,
    collegeDean: resolveDeanFromUsers(org) || org.collegeDean,
    membersList: existing
  };
}

/**
 * GET /api/organizations/public
 * Public read-only list of active organizations with DB-resolved President names.
 * Excludes all sensitive member directories and attachments.
 */
organizationController.get('/public', (_req: Request, res: Response) => {
  const orgs = organizationRepository
    .findAll()
    .filter((org) => org.status !== 'Inactive' && !['ADMIN', 'COLLEGE'].includes((org.id || '').toUpperCase()))
    .map((org) => ({
      id: org.id,
      acronym: org.acronym,
      name: org.name,
      description: org.description,
      registeredNumber: org.registeredNumber,
      status: org.status,
      nature: org.nature,
      president: resolvePresidentFromUsers(org)
    }));

  return res.status(200).json({
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    message: `Retrieved ${orgs.length} public student organizations`,
    data: orgs
  });
});

// Protect all other organization routes with authenticated session
organizationController.use(requireAuth);

function normalizeOrgCounts(org: StudentOrganization): StudentOrganization {
  const membersList = Array.isArray(org.membersList) ? org.membersList : [];
  const attachments = Array.isArray(org.attachments) ? org.attachments : [];
  return {
    ...org,
    membersList,
    attachments,
    memberCount: membersList.length,
    attachmentCount: attachments.length
  };
}

/**
 * Sanitizes an organization record for external/unauthorized callers.
 * Completely strips membersList and attachments, and conceals internal counts.
 */
function sanitizeOrgForExternal(org: StudentOrganization): Partial<StudentOrganization> {
  const sanitized: Partial<StudentOrganization> = { ...org };
  delete sanitized.membersList;
  delete sanitized.attachments;
  delete sanitized.memberCount;
  delete sanitized.attachmentCount;
  return sanitized;
}

/**
 * GET /api/organizations
 * Returns list of organizations. Members and attachments are redacted for organizations
 * the caller is not authorized to inspect.
 */
organizationController.get('/', (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  const orgs = organizationRepository.findAll();
  const sanitizedOrgs = orgs.map(org => {
    const enriched = mergeAccountMembersIntoOrg(org);
    if (canViewOrgPrivateData(req.authUser, org.id)) {
      return normalizeOrgCounts(enriched);
    }
    return sanitizeOrgForExternal(enriched);
  });

  const response: ApiResponse<any[]> = {
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    message: `Retrieved ${sanitizedOrgs.length} student organizations`,
    data: sanitizedOrgs
  };
  return res.status(200).json(response);
});

/**
 * GET /api/organizations/:id
 * Returns single organization profile. Sanitizes protected data if caller is not authorized.
 */
organizationController.get('/:id', (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  const org = organizationRepository.findById(req.params.id);
  if (!org) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Organization ${req.params.id} not found.`
    });
  }

  const isAuth = canViewOrgPrivateData(req.authUser, org.id);
  const enriched = mergeAccountMembersIntoOrg(org);
  const data = isAuth ? normalizeOrgCounts(enriched) : sanitizeOrgForExternal(enriched);

  return res.status(200).json({
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    message: isAuth
      ? 'Organization retrieved with full permissions'
      : 'Organization general overview retrieved (members and attachments restricted)',
    data
  });
});

/**
 * GET /api/organizations/:id/members
 * Returns organization members directory. Strictly returns 403 Forbidden for unauthorized requests.
 */
organizationController.get('/:id/members', (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  const org = organizationRepository.findById(req.params.id);
  if (!org) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Organization ${req.params.id} not found.`
    });
  }

  if (!canViewOrgPrivateData(req.authUser, org.id)) {
    return res.status(403).json({
      timestamp: new Date().toISOString(),
      status: 403,
      success: false,
      code: 'FORBIDDEN',
      message: `403 Forbidden: Access to ${org.name} (${org.id}) members is restricted to authorized members and reviewers of this organization.`
    });
  }

  const members = mergeAccountMembersIntoOrg(org).membersList || [];
  return res.status(200).json({
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    message: `Retrieved ${members.length} members for ${org.id}`,
    data: members
  });
});

/**
 * GET /api/organizations/:id/attachments
 * Returns organization accreditation attachments. Strictly returns 403 Forbidden for unauthorized requests.
 */
organizationController.get('/:id/attachments', (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  const org = organizationRepository.findById(req.params.id);
  if (!org) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Organization ${req.params.id} not found.`
    });
  }

  if (!canViewOrgPrivateData(req.authUser, org.id)) {
    return res.status(403).json({
      timestamp: new Date().toISOString(),
      status: 403,
      success: false,
      code: 'FORBIDDEN',
      message: `403 Forbidden: Access to ${org.name} (${org.id}) attachments is restricted to authorized members and reviewers of this organization.`
    });
  }

  const attachments = org.attachments || [];
  return res.status(200).json({
    timestamp: new Date().toISOString(),
    status: 200,
    success: true,
    message: `Retrieved ${attachments.length} attachments for ${org.id}`,
    data: attachments
  });
});

/**
 * POST /api/organizations
 * Creates a new student organization. Strictly restricted to System Administrators.
 */
organizationController.post('/', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  const body = req.body;
  if (!body.name || !body.acronym) {
    return res.status(400).json({
      timestamp: new Date().toISOString(),
      status: 400,
      success: false,
      message: 'Organization name and acronym are required.'
    });
  }

  const rawKey = (body.id || body.acronym || '').trim();
  const existing = organizationRepository.findById(rawKey);
  const orgId = existing ? existing.id : rawKey.toUpperCase();
  const membersList = Array.isArray(body.membersList)
    ? body.membersList
    : (existing?.membersList || []);
  const attachments = Array.isArray(body.attachments)
    ? body.attachments
    : (existing?.attachments || []);

  const toSave: StudentOrganization = {
    ...(existing || {}),
    ...body,
    id: orgId,
    name: body.name.trim(),
    acronym: (body.acronym || existing?.acronym || orgId).trim().toUpperCase(),
    status: body.status || existing?.status || 'Active',
    registeredNumber: body.registeredNumber || existing?.registeredNumber || `MSUN-SO-${new Date().getFullYear()}`,
    dateOfApplication: body.dateOfApplication || existing?.dateOfApplication || new Date().toISOString().split('T')[0],
    membersList,
    attachments,
    memberCount: membersList.length,
    attachmentCount: attachments.length
  };

  try {
    const saved = await organizationRepository.save(toSave);
    recordAuditLog({
      actor: req.authUser,
      action: existing ? 'ORG_UPDATE' : 'ORG_CREATE',
      entityType: 'organization',
      entityId: saved.id,
      details: {
        name: saved.name,
        acronym: saved.acronym,
        memberCount: saved.memberCount,
        attachmentCount: saved.attachmentCount
      },
      ipAddress: req.ip
    });
    void emitSystemNotificationWithEmail({
      type: 'SYSTEM',
      title: existing ? `Organization Updated: ${saved.name}` : `New Organization Added: ${saved.name}`,
      message: `${req.authUser?.name || 'System User'} (${req.authUser?.activeRole || req.authUser?.role || 'User'}) ${existing ? 'updated' : 'added'} organization "${saved.name}" (${saved.acronym}).`,
      activityTitle: `${saved.name} (${saved.acronym})`,
      stageName: 'Organization Management',
      actorName: req.authUser?.name || 'System User',
      actorRole: req.authUser?.activeRole || req.authUser?.role || 'User',
      targetOrgId: saved.acronym || saved.id,
      targetRole: 'ROLE_ADMIN'
    });
    return res.status(existing ? 200 : 201).json({
      timestamp: new Date().toISOString(),
      status: existing ? 200 : 201,
      success: true,
      message: `Organization "${saved.name}" (${saved.acronym}) ${existing ? 'updated' : 'created'} successfully`,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to save organization to database.'
    });
  }
});

/**
 * PUT /api/organizations/:id
 * Updates an organization's configuration. Strictly restricted to System Administrators.
 */
organizationController.put('/:id', requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  const existing = organizationRepository.findById(req.params.id);
  if (!existing) {
    return res.status(404).json({
      timestamp: new Date().toISOString(),
      status: 404,
      success: false,
      message: `Organization ${req.params.id} not found.`
    });
  }

  const membersList = Array.isArray(req.body.membersList)
    ? req.body.membersList
    : (existing.membersList || []);
  const attachments = Array.isArray(req.body.attachments)
    ? req.body.attachments
    : (existing.attachments || []);

  const toSave: StudentOrganization = {
    ...existing,
    ...req.body,
    id: existing.id,
    membersList,
    attachments,
    memberCount: membersList.length,
    attachmentCount: attachments.length
  };

  try {
    const saved = await organizationRepository.save(toSave);
    recordAuditLog({
      actor: req.authUser,
      action: 'ORG_UPDATE',
      entityType: 'organization',
      entityId: saved.id,
      details: {
        name: saved.name,
        acronym: saved.acronym,
        memberCount: saved.memberCount,
        attachmentCount: saved.attachmentCount
      },
      ipAddress: req.ip
    });
    void emitSystemNotificationWithEmail({
      type: 'SYSTEM',
      title: `Organization Updated: ${saved.name}`,
      message: `${req.authUser?.name || 'System User'} (${req.authUser?.activeRole || req.authUser?.role || 'User'}) updated organization "${saved.name}" (${saved.acronym}).`,
      activityTitle: `${saved.name} (${saved.acronym})`,
      stageName: 'Organization Management',
      actorName: req.authUser?.name || 'System User',
      actorRole: req.authUser?.activeRole || req.authUser?.role || 'User',
      targetOrgId: saved.acronym || saved.id,
      targetRole: 'ROLE_ADMIN'
    });
    return res.status(200).json({
      timestamp: new Date().toISOString(),
      status: 200,
      success: true,
      message: `Organization "${saved.name}" updated successfully`,
      data: saved
    });
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: err?.message || 'Failed to update organization in database.'
    });
  }
});
