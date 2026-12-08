import { Activity, ActivityDesignForm, StudentOrganization, UserAccount } from '../types';
import { ORGANIZATIONS, INITIAL_USER_ACCOUNTS, isOrgMatch, isCollegeOrg } from '../data/initialData';
import { cleanPersonName, formatPosition } from './accomplishmentSignatories';
import { resolveControlNumberOrg, resolveControlNumberYear } from './controlNumber';
import { getOfficialSignatoryOption, getCampusCode } from '../services/optionsService';

export interface DadSignatoryDetails {
  name: string;
  role: string;
}

export interface DadSignatoryBlock {
  num: number;
  label: string;
  name: string;
  role: string;
}

export interface DadSignatoryRow {
  left: DadSignatoryBlock;
  right?: DadSignatoryBlock;
}

function getSyncedUserAccounts(): UserAccount[] {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem('msun_user_accounts');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    }
  } catch {}
  return [];
}

function getLiveUserAccounts(): UserAccount[] {
  const synced = getSyncedUserAccounts();
  return synced.length > 0 ? synced : INITIAL_USER_ACCOUNTS;
}

function getLiveOrganizations(): StudentOrganization[] {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem('msun_student_organizations');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    }
  } catch {}
  return ORGANIZATIONS;
}

function matchesActivityOrg(candidate: string | undefined | null, activityOrgId: string, orgAcronym: string): boolean {
  if (!candidate) return false;
  return (
    isOrgMatch(candidate, activityOrgId) ||
    isOrgMatch(candidate, orgAcronym) ||
    candidate.trim().toUpperCase() === activityOrgId.trim().toUpperCase() ||
    candidate.trim().toUpperCase() === orgAcronym.trim().toUpperCase()
  );
}

function getAllUserEntriesForLookup(u: UserAccount): Array<{
  orgId?: string;
  actualOrg?: string;
  parentOrg?: string;
  collegeId?: string;
  role: string;
  displayRole: string;
  selectedRole?: string;
}> {
  const entries = [
    {
      orgId: u.orgId,
      actualOrg: u.actualOrg,
      parentOrg: u.parentOrg,
      collegeId: u.collegeId,
      role: String(u.role || ''),
      displayRole: String(u.displayRole || ''),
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
        role: String(add.systemRole || ''),
        displayRole: String(add.displayRole || add.customRole || ''),
        selectedRole: add.selectedRole
      });
    }
  }
  return entries;
}

function extractUserFullName(u: UserAccount): string {
  const combined = (u.name || `${u.firstName || ''} ${u.lastName || ''}`.trim()).trim();
  return cleanPersonName(combined);
}

/**
 * Resolves the Organization Adviser signatory automatically from live accounts / organizations.
 */
export function resolveDadAdviserSignatory(
  activity: Activity,
  _form?: Partial<ActivityDesignForm>
): DadSignatoryDetails {
  const orgAcronym = resolveDadOrgAcronym(activity);
  const rawOrgId = (activity.orgId || activity.office || '').trim();
  const roleLabel = `${orgAcronym} Adviser`;

  // 1. Check live user accounts (primary org & additional organizations)
  const findAdviserInAccounts = (accounts: UserAccount[]): string => {
    const match = accounts.find((u) => {
      if (u.isActive === false) return false;
      return getAllUserEntriesForLookup(u).some((entry) => {
        const isAdviserRole =
          entry.role.toUpperCase() === 'ROLE_ADVISER' ||
          `${entry.displayRole} ${entry.selectedRole || ''}`.toLowerCase().includes('adviser') ||
          `${entry.displayRole} ${entry.selectedRole || ''}`.toLowerCase().includes('advisor');
        if (!isAdviserRole) return false;
        return (
          matchesActivityOrg(entry.orgId, rawOrgId, orgAcronym) ||
          matchesActivityOrg(entry.actualOrg, rawOrgId, orgAcronym) ||
          matchesActivityOrg(entry.parentOrg, rawOrgId, orgAcronym)
        );
      });
    });
    return match ? extractUserFullName(match) : '';
  };

  // 1. Check live organizations first (populated directly from PostgreSQL by OrganizationController for ALL users)
  let adviserName = '';
  const liveOrgs = getLiveOrganizations();
  const matchedLiveOrg = liveOrgs.find(
    (o) =>
      matchesActivityOrg(o.id, rawOrgId, orgAcronym) ||
      matchesActivityOrg(o.acronym, rawOrgId, orgAcronym)
  );
  if (matchedLiveOrg?.facultyAdviser && matchedLiveOrg.facultyAdviser.trim().toLowerCase() !== 'faculty adviser') {
    adviserName = cleanPersonName(matchedLiveOrg.facultyAdviser);
  }

  // 2. Check synced live user accounts (populated for admins or local cache)
  if (!adviserName) {
    const syncedUsers = getSyncedUserAccounts();
    if (syncedUsers.length > 0) {
      adviserName = findAdviserInAccounts(syncedUsers);
    }
  }

  // 3. Fallback to initial seed accounts & organizations
  if (!adviserName) {
    adviserName = findAdviserInAccounts(INITIAL_USER_ACCOUNTS);
  }
  if (!adviserName) {
    const seedOrg = ORGANIZATIONS.find(
      (o) =>
        matchesActivityOrg(o.id, rawOrgId, orgAcronym) ||
        matchesActivityOrg(o.acronym, rawOrgId, orgAcronym)
    );
    if (seedOrg?.facultyAdviser) {
      adviserName = cleanPersonName(seedOrg.facultyAdviser);
    }
  }

  return {
    name: adviserName || 'ORGANIZATION ADVISER',
    role: roleLabel
  };
}

/**
 * Resolves the College Dean signatory automatically for college organizations.
 */
export function resolveDadDeanSignatory(
  activity: Activity,
  _form?: Partial<ActivityDesignForm>
): DadSignatoryDetails {
  const rawOrgId = (activity.orgId || activity.office || '').trim();
  const orgAcronym = resolveDadOrgAcronym(activity);
  const upper = rawOrgId.toUpperCase();
  const collegeCode =
    upper === 'CMFS' || upper === 'FIMSSO'
      ? 'CFMS'
      : upper === 'ELSSA'
        ? 'CELS'
        : upper.startsWith('CBIT')
          ? 'CBIT'
          : upper.startsWith('CESS')
            ? 'CESS'
            : upper || orgAcronym;
  const roleLabel = `${collegeCode} College Dean`;

  const findDeanInAccounts = (accounts: UserAccount[]): string => {
    const match = accounts.find((u) => {
      if (u.isActive === false) return false;
      return getAllUserEntriesForLookup(u).some((entry) => {
        const roleText = `${entry.role} ${entry.displayRole} ${entry.selectedRole || ''}`.toLowerCase();
        const isDeanRole = entry.role.toUpperCase() === 'ROLE_DEAN' || roleText.includes('dean');
        if (!isDeanRole) return false;
        return (
          matchesActivityOrg(entry.collegeId, rawOrgId, orgAcronym) ||
          matchesActivityOrg(entry.orgId, rawOrgId, orgAcronym) ||
          matchesActivityOrg(entry.actualOrg, rawOrgId, orgAcronym) ||
          matchesActivityOrg(entry.parentOrg, rawOrgId, orgAcronym) ||
          roleText.includes(collegeCode.toLowerCase())
        );
      });
    });
    return match ? extractUserFullName(match) : '';
  };

  // 1. Check live organizations first (populated directly from PostgreSQL by OrganizationController for ALL users)
  let deanName = '';
  const liveOrgs = getLiveOrganizations();
  const matchedLiveOrg = liveOrgs.find(
    (o) =>
      matchesActivityOrg(o.id, rawOrgId, orgAcronym) ||
      matchesActivityOrg(o.acronym, rawOrgId, orgAcronym)
  );
  if (matchedLiveOrg?.collegeDean) {
    deanName = cleanPersonName(matchedLiveOrg.collegeDean);
  }

  // 2. Check synced live user accounts
  if (!deanName) {
    const syncedUsers = getSyncedUserAccounts();
    if (syncedUsers.length > 0) {
      deanName = findDeanInAccounts(syncedUsers);
    }
  }

  // 3. Fallback to seed accounts
  if (!deanName) {
    deanName = findDeanInAccounts(INITIAL_USER_ACCOUNTS);
  }

  return {
    name: deanName || 'COLLEGE DEAN',
    role: roleLabel
  };
}

/**
 * Resolves an institutional signatory slot using hybrid priority:
 * 1. If the Options Manager entry has `preferManualOverride === true`, use Options Manager directly.
 * 2. If `autoResolveRole` is provided (e.g. ROLE_OSD for OSD Director or ROLE_OVCSAS for OVCSAS),
 *    auto-resolve from live active user accounts in the system.
 * 3. Otherwise fall back to the editable Options Manager (`official_signatory`) entry, then static fallback.
 */
export function resolveInstitutionalSignatory(
  slot: 'OSD_DIRECTOR' | 'OVCSAS' | 'VCAF' | 'CHANCELLOR' | 'ME_DAD' | 'ME_ACRPT',
  fallbackName: string,
  fallbackRole: string,
  autoResolveRole?: 'ROLE_OSD' | 'ROLE_OVCSAS'
): DadSignatoryDetails {
  const opt = getOfficialSignatoryOption(slot);
  const optName = (opt?.label || '').trim();
  const optRole = (opt?.description || '').trim() || fallbackRole;

  if (opt?.metadata?.preferManualOverride === true && optName) {
    return { name: optName, role: optRole };
  }

  if (autoResolveRole) {
    const liveUsers = getLiveUserAccounts();
    const findOfficialAccount = (accounts: UserAccount[]): string => {
      const candidates = accounts.filter(u => {
        if (u.isActive === false) return false;
        return getAllUserEntriesForLookup(u).some(entry => {
          const rUpper = entry.role.toUpperCase();
          if (autoResolveRole === 'ROLE_OSD') {
            return rUpper === 'ROLE_OSD' || rUpper.includes('OSD');
          }
          return rUpper === 'ROLE_OVCSAS' || rUpper.includes('OVCSAS');
        });
      });
      if (candidates.length === 0) return '';

      // Prefer exact Director / Vice Chancellor title before general office staff
      const preferred = candidates.find(u =>
        getAllUserEntriesForLookup(u).some(entry => {
          const label = `${entry.displayRole} ${entry.selectedRole || ''}`.toLowerCase();
          if (autoResolveRole === 'ROLE_OSD') {
            return label.includes('director');
          }
          return label.includes('vice chancellor') || label.includes('ovcsas');
        })
      );
      const chosen = preferred || candidates[0];
      return chosen ? extractUserFullName(chosen) : '';
    };

    const resolvedFromLive = findOfficialAccount(liveUsers);
    if (resolvedFromLive) {
      return { name: resolvedFromLive, role: optRole };
    }
  }

  return {
    name: optName || fallbackName,
    role: optRole
  };
}

/**
 * Builds the ordered 2-column signatory rows for DAD preview, PDF/HTML, and DOCX exports.
 * - College orgs (8 signatories): Prepared by, Adviser, College Dean, OSD Director | OVCSAS, VCAF, Chancellor, M&E
 * - Central orgs (7 signatories): Prepared by, Adviser, OSD Director, OVCSAS | VCAF, Chancellor, M&E
 */
export function resolveDadSignatoryRows(
  activity: Activity,
  form?: Partial<ActivityDesignForm>
): DadSignatoryRow[] {
  const prepared = resolveDadPreparedBySignatory(activity, form);
  const adviser = resolveDadAdviserSignatory(activity, form);
  const osd = resolveInstitutionalSignatory('OSD_DIRECTOR', 'SYLVIA C. LABIAL, RPM', 'Director, OSD', 'ROLE_OSD');
  const ovcsas = resolveInstitutionalSignatory('OVCSAS', 'ARLEEN B. UY, MPA', 'Vice Chancellor for Student Affairs and Services', 'ROLE_OVCSAS');
  const vcaf = resolveInstitutionalSignatory('VCAF', 'RHODA D. PERPETUA, CPA', 'Vice Chancellor for Administration and Finance');
  const chancellor = resolveInstitutionalSignatory('CHANCELLOR', 'ELNOR C. ROA, PhD', 'Chancellor');
  const meDad = resolveInstitutionalSignatory('ME_DAD', 'RAFAEL J. VICENTE', 'Monitoring and Evaluation Personnel');
  const isCollege = isCollegeOrg(activity.orgId);

  if (isCollege) {
    const dean = resolveDadDeanSignatory(activity, form);
    return [
      {
        left: { num: 1, label: 'Prepared by:', name: prepared.name, role: prepared.role },
        right: { num: 5, label: 'Endorsed by:', name: ovcsas.name, role: ovcsas.role }
      },
      {
        left: { num: 2, label: 'Endorsed by:', name: adviser.name, role: adviser.role },
        right: { num: 6, label: 'Funds Cleared by:', name: vcaf.name, role: vcaf.role }
      },
      {
        left: { num: 3, label: 'Endorsed by:', name: dean.name, role: dean.role },
        right: { num: 7, label: 'Approved by:', name: chancellor.name, role: chancellor.role }
      },
      {
        left: { num: 4, label: 'Reviewed by:', name: osd.name, role: osd.role },
        right: { num: 8, label: 'Recorded by:', name: meDad.name, role: meDad.role }
      }
    ];
  }

  return [
    {
      left: { num: 1, label: 'Prepared by:', name: prepared.name, role: prepared.role },
      right: { num: 5, label: 'Funds Cleared by:', name: vcaf.name, role: vcaf.role }
    },
    {
      left: { num: 2, label: 'Endorsed by:', name: adviser.name, role: adviser.role },
      right: { num: 6, label: 'Approved by:', name: chancellor.name, role: chancellor.role }
    },
    {
      left: { num: 3, label: 'Reviewed by:', name: osd.name, role: osd.role },
      right: { num: 7, label: 'Recorded by:', name: meDad.name, role: meDad.role }
    },
    {
      left: { num: 4, label: 'Endorsed by:', name: ovcsas.name, role: ovcsas.role }
    }
  ];
}

/**
 * Resolves the primary organization acronym for an activity,
 * respecting sub-organizations and official naming standards.
 */
export function resolveDadOrgAcronym(activity: Activity): string {
  const rawId = (activity.orgId || activity.office || '').trim();
  const subOrg = ((activity as any).subOrg || (activity as any).actualOrg || '').trim();

  // If subOrg is present and distinct from parent/college, prioritize it
  if (subOrg && !isOrgMatch(subOrg, rawId)) {
    return subOrg;
  }

  // Match against registered parent organizations
  const matched = ORGANIZATIONS.find(o => 
    isOrgMatch(o.id, rawId) || 
    isOrgMatch(o.acronym, rawId) || 
    o.id.toUpperCase() === rawId.toUpperCase() || 
    o.acronym.toUpperCase() === rawId.toUpperCase()
  );

  if (matched) {
    return matched.acronym;
  }

  // Standard acronym mapping fallbacks
  const upper = rawId.toUpperCase();
  if (upper === 'CBIT' || upper === 'CBIT SEC') return 'CBIT SEC';
  if (upper === 'CELS' || upper === 'ELSSA') return 'ELSSA';
  if (upper === 'CESS' || upper === 'CESS SO') return 'CESS SO';
  if (upper === 'CFMS' || upper === 'CMFS' || upper === 'FIMSSO') return 'FIMSSO';
  if (upper === 'KAABAG') return 'KAABAG';
  if (upper === 'SENSSO' || upper === 'SENSO') return 'SenSSo';
  if (upper === 'SSC') return 'SSC';

  return rawId || 'SSC';
}

/**
 * Resolves the "Prepared by:" signatory name and role for DAD exports, print, and preview.
 * - Extracts clean student name without parentheses
 * - Prevents cross-organization bleed (e.g., displaying "SSC Senator" for CBIT SEC activities)
 * - Identifies organization-specific leadership roles (e.g., "CBIT SEC President", "ELSSA President")
 */
export function resolveDadPreparedBySignatory(
  activity: Activity,
  form?: Partial<ActivityDesignForm>
): DadSignatoryDetails {
  const orgAcronym = resolveDadOrgAcronym(activity);
  const isSscOrg = isOrgMatch(orgAcronym, 'SSC');

  const matchedOrg = ORGANIZATIONS.find(o => 
    isOrgMatch(o.id, activity.orgId) || 
    isOrgMatch(o.acronym, activity.orgId) ||
    isOrgMatch(o.acronym, orgAcronym)
  );

  // 1. Raw name from form or activity
  const rawName = (form?.submittedBy || activity.proposedBy || matchedOrg?.president || 'STUDENT LEADER').trim();

  // 2. Extract potential embedded role from parentheses: e.g. "Joshua Paul Mendoza (President)"
  let extractedPosition = '';
  const parenMatch = rawName.match(/\((.*?)\)/);
  if (parenMatch && parenMatch[1]) {
    extractedPosition = parenMatch[1].trim();
  }

  // 3. Clean person name
  let cleanName = cleanPersonName(rawName);
  if (!cleanName || cleanName === 'STUDENT LEADER') {
    cleanName = cleanPersonName(matchedOrg?.president) || 'STUDENT LEADER';
  }

  // 4. Role resolution
  let role = (form?.submittedByRole || '').trim();

  // Strip legacy buggy fallback (where "SSC Senator" was erroneously hardcoded for other orgs)
  if (role) {
    const isLegacyBuggyFallback = 
      (!isSscOrg && (/^SSC\b/i.test(role) || /Senator/i.test(role))) ||
      role.toLowerCase().includes('senator, planning and development');
    if (isLegacyBuggyFallback) {
      role = '';
    }
  }

  // If no user-specified role, check position extracted from parentheses
  if (!role && extractedPosition) {
    if (isSscOrg || (!extractedPosition.toLowerCase().startsWith('ssc') && !extractedPosition.toLowerCase().includes('senator'))) {
      role = extractedPosition;
    }
  }

  // If still no role, match person with known members in organization roster
  if (!role && matchedOrg?.membersList?.length) {
    const member = matchedOrg.membersList.find(m => {
      const memberClean = cleanPersonName(m.fullName);
      return memberClean === cleanName || cleanName.includes(memberClean) || memberClean.includes(cleanName);
    });
    if (member?.role) {
      role = member.role;
    }
  }

  // If person matches org president
  if (!role && matchedOrg?.president && cleanPersonName(matchedOrg.president) === cleanName) {
    role = 'President';
  }

  // Update legacy abbreviations if present
  if (role.toLowerCase().startsWith('cbit ') && orgAcronym === 'CBIT SEC') {
    role = role.replace(/^cbit\s+/i, 'CBIT SEC ');
  } else if (role.toLowerCase().startsWith('cess ') && orgAcronym === 'CESS SO') {
    role = role.replace(/^cess\s+/i, 'CESS SO ');
  } else if (role.toLowerCase().startsWith('cels ') && orgAcronym === 'ELSSA') {
    role = role.replace(/^cels\s+/i, 'ELSSA ');
  } else if ((role.toLowerCase().startsWith('cfms ') || role.toLowerCase().startsWith('cmfs ')) && orgAcronym === 'FIMSSO') {
    role = role.replace(/^(cfms|cmfs)\s+/i, 'FIMSSO ');
  }

  // If role is empty, default to org president
  if (!role) {
    role = `${orgAcronym} President`;
  } else {
    // If role does not mention the org acronym, prepend orgAcronym
    const cleanRoleUpper = role.toUpperCase();
    if (!cleanRoleUpper.includes(orgAcronym.toUpperCase()) && !cleanRoleUpper.includes('PRESIDENT / HEAD')) {
      role = `${orgAcronym} ${role}`;
    }
    role = formatPosition(role, orgAcronym);
  }

  return {
    name: cleanName,
    role: role
  };
}

/**
 * Resolves the official DAD Control Number matching MSUN standard:
 * e.g., MSUN-CBIT SEC-DAD-_____-2026-REV___ or MSUN-SSC-DAD-_____-2026-REV___
 * (The sequence number and revision blank are left with underlines for handwriting)
 */
export function getDadControlNo(
  activity?: Activity | null,
  form?: Partial<ActivityDesignForm>
): string {
  // If user provided a specific non-legacy control number, use it
  if (form?.controlNumber && form.controlNumber.trim()) {
    const raw = form.controlNumber.trim();
    // Discard outdated legacy placeholder strings
    if (!raw.includes('ACCOM-REV') && !raw.includes('001-2025-REV00')) {
      return raw;
    }
  }

  const orgCode = resolveControlNumberOrg(activity);

  // Extract year from fiscalYear, startDate, dateImplementation, or current year
  let year = resolveControlNumberYear(activity);
  if (!activity?.fiscalYear && !activity?.startDate && form?.dateImplementation) {
    const yMatch = form.dateImplementation.match(/\b(20\d\d)\b/);
    if (yMatch) year = yMatch[1];
  }

  return `${getCampusCode()}-${orgCode}-DAD-_____-${year}-REV___`;
}

/**
 * Resolves the "Included in the (_____) Year: (_____)" line for DAD documents
 */
export function resolveDadPoeLine(form?: Partial<ActivityDesignForm>): {
  label: string;
  isYes: boolean;
  isNo: boolean;
} {
  const plan = form?.includedInPdsPlan?.trim();
  const rawYear = form?.includedInPdsYear?.trim();
  const year = rawYear || '';

  const planDisplay = plan || '_____';
  const yearDisplay = year || '_____';

  const label = `Included in the (${planDisplay}) Year: (${yearDisplay})`;
  const isYes = form?.includedInPdsStatus !== 'No';
  const isNo = form?.includedInPdsStatus === 'No';

  return { label, isYes, isNo };
}

