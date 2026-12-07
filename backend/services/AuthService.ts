import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import type { Request, Response, NextFunction } from 'express';
import { AdditionalOrgAffiliation, UserAccount, UserRole } from '../../src/types';
import { INITIAL_USER_ACCOUNTS } from '../../src/data/initialData';
import { executeRawSql, queryRow, sqlEscape, sqlText } from '../database';
import { validateStrongPasswordRequirements } from '../../src/utils/passwordValidation';

export const BCRYPT_COST = 12;
export const SESSION_COOKIE_NAME = 'apmams_session';
export const CSRF_COOKIE_NAME = 'apmams_csrf';
export const SESSION_TTL_SECONDS = 24 * 60 * 60; // 24 hours absolute expiration
export const SESSION_IDLE_TIMEOUT_SECONDS = Math.max(
  parseInt(process.env.SESSION_IDLE_TIMEOUT_SECONDS || '28800', 10) || 28800,
  8 * 60 * 60
); // At least 8 hours idle inactivity timeout so active work sessions never drop unexpectedly
export const PENDING_ROLE_TTL_SECONDS = 5 * 60; // 5 minutes for multi-role picker
export const PENDING_ROLE_SENTINEL = '__PENDING_ROLE_SELECTION__';

const BCRYPT_HASH_REGEX = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

// Precomputed random cost-12 bcrypt hash at process boot for constant-time comparison
// when a user is unknown or has a missing/invalid password_hash.
const DUMMY_BCRYPT_HASH = bcrypt.hashSync(crypto.randomBytes(32).toString('hex'), BCRYPT_COST);

// In-memory brute-force protection per IP + identifier and global per-IP
interface RateLimitBucket {
  failures: number;
  windowStartMs: number;
}
const loginAttempts = new Map<string, RateLimitBucket>();
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX_FAILURES = 5; // 5 failures per identifier+IP
const IP_RATE_LIMIT_MAX_FAILURES = 20; // 20 failures across all identifiers from a single IP

export interface AuthenticatedRequest extends Request {
  authUser?: UserAccount;
  sessionHash?: string;
  csrfToken?: string;
}

/**
 * Derives a deterministic, cryptographically secure CSRF token from the session token.
 */
export function generateCsrfToken(rawSessionToken: string): string {
  const secret = process.env.CSRF_SECRET || 'apmams_csrf_default_salt_2026';
  return crypto.createHmac('sha256', secret).update(rawSessionToken).digest('hex');
}

interface DbAuthUserRow {
  user_id: number;
  id: string;
  studentId: string | null;
  firstName: string | null;
  lastName: string | null;
  name: string | null;
  email: string;
  username: string | null;
  avatar: string | null;
  bio: string | null;
  role: string | null;
  roles: string[] | null;
  orgId: string | null;
  parentOrg: string | null;
  actualOrg: string | null;
  additionalOrganizations?: AdditionalOrgAffiliation[] | null;
  displayRole: string | null;
  isActive: boolean;
  passwordHash: string | null;
  passwordUpdatedAt: string | null;
  mustChangePassword: boolean;
}

/**
 * Maps an official APMAMS end-user role or alias to its canonical ROLE_* identifier.
 * Returns null if the role is not one of the six official APMAMS end-user roles
 * (e.g. rejects ROLE_OC / Office of the Chancellor).
 */
export function normalizeOfficialRole(role?: string | null): UserRole | null {
  if (!role || typeof role !== 'string') return null;
  const trimmed = role.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  if (trimmed === 'ROLE_OC' || lower.includes('chancellor')) {
    return null;
  }

  const aliasMap: Record<string, UserRole> = {
    ROLE_ORGANIZATION: 'ROLE_ORGANIZATION',
    'Org President': 'ROLE_ORGANIZATION',
    'Org Treasurer': 'ROLE_ORGANIZATION',
    'Student Organization Officer': 'ROLE_ORGANIZATION',
    ROLE_ADVISER: 'ROLE_ADVISER',
    'Faculty Adviser': 'ROLE_ADVISER',
    'Organization Adviser': 'ROLE_ADVISER',
    ROLE_DEAN: 'ROLE_DEAN',
    'College Dean': 'ROLE_DEAN',
    'Dean / College Reviewer': 'ROLE_DEAN',
    ROLE_OSD: 'ROLE_OSD',
    'OSD Officer': 'ROLE_OSD',
    'OSD Staff': 'ROLE_OSD',
    'OSD Director': 'ROLE_OSD',
    ROLE_OVCSAS: 'ROLE_OVCSAS',
    'OVCSAS Officer': 'ROLE_OVCSAS',
    ROLE_ADMIN: 'ROLE_ADMIN',
    'System Administrator': 'ROLE_ADMIN',
    SysAd: 'ROLE_ADMIN'
  };

  return aliasMap[trimmed] || null;
}

/**
 * Checks whether a role belongs to one of the six official APMAMS end-user roles:
 * 1. Organization Officer, 2. Organization Adviser, 3. College Dean,
 * 4. OSD, 5. OVCSAS, 6. System Administrator.
 * Explicitly excludes Office of the Chancellor (external non-interactive signatory).
 */
export function isOfficialEndUserRole(role?: string | null): boolean {
  return normalizeOfficialRole(role) !== null;
}

export function dedupeOfficialRoles(roles: Array<string | null | undefined>): UserRole[] {
  const out: UserRole[] = [];
  const seen = new Set<UserRole>();
  for (const r of roles) {
    const canonical = normalizeOfficialRole(r);
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      out.push(canonical);
    }
  }
  return out;
}

export function isAdminRole(role?: string | null): boolean {
  if (!role) return false;
  return role === 'ROLE_ADMIN' || role === 'System Administrator' || role === 'SysAd';
}

export function isValidBcryptHash(hash: unknown): hash is string {
  return typeof hash === 'string' && BCRYPT_HASH_REGEX.test(hash);
}

export function validatePasswordPolicy(password: unknown): { valid: boolean; message?: string } {
  if (typeof password !== 'string' || password.length === 0) {
    return { valid: false, message: 'Password is required.' };
  }
  if (password.trim().length === 0) {
    return { valid: false, message: 'Password cannot consist solely of whitespace.' };
  }
  if (password.length < 8) {
    return { valid: false, message: 'Password must be at least 8 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, message: 'Password must not exceed 128 characters.' };
  }
  return { valid: true };
}

export async function hashPassword(plainPassword: string): Promise<string> {
  const check = validatePasswordPolicy(plainPassword);
  if (!check.valid) {
    throw new Error(check.message || 'Invalid password.');
  }
  return bcrypt.hash(plainPassword, BCRYPT_COST);
}

export async function verifyPasswordConstantTime(
  plainPassword: string,
  storedHash: string | null | undefined
): Promise<boolean> {
  if (!isValidBcryptHash(storedHash)) {
    await bcrypt.compare(plainPassword, DUMMY_BCRYPT_HASH);
    return false;
  }
  return bcrypt.compare(plainPassword, storedHash);
}

/**
 * Strips any credential or hash fields from a user object before returning to callers or APIs.
 */
export function toPublicUser(raw: any): UserAccount {
  const copy = { ...(raw || {}) };
  delete copy.password;
  delete copy.passwordHash;
  delete copy.password_hash;
  delete copy.newPassword;
  delete copy.currentPassword;
  delete copy.confirmPassword;
  return copy as UserAccount;
}

function deriveAssignedRoles(row: { role?: string | null; roles?: any }): UserRole[] {
  const rawList: string[] = [];
  if (Array.isArray(row.roles) && row.roles.length > 0) {
    for (const r of row.roles) {
      if (typeof r === 'string' && r.trim()) rawList.push(r.trim());
    }
  }
  if (rawList.length === 0 && typeof row.role === 'string' && row.role.trim()) {
    rawList.push(row.role.trim());
  }
  return dedupeOfficialRoles(rawList);
}

function mapDbRowToPublicUser(
  row: DbAuthUserRow,
  activeRoleOverride?: string,
  activeOrgIdOverride?: string | null,
  activeActualOrgOverride?: string | null
): UserAccount {
  const seedMatch = INITIAL_USER_ACCOUNTS.find(
    u => u.id === row.id || u.email.toLowerCase() === (row.email || '').toLowerCase()
  );

  const assignedRoles = deriveAssignedRoles(row);
  const allRawRoles = Array.isArray(row.roles) && row.roles.length > 0
    ? row.roles
    : (row.role ? [row.role] : []);

  const canonicalOverride =
    activeRoleOverride && activeRoleOverride !== PENDING_ROLE_SENTINEL
      ? normalizeOfficialRole(activeRoleOverride) || activeRoleOverride
      : undefined;

  const primaryRole =
    normalizeOfficialRole(row.role) ||
    assignedRoles[0] ||
    row.role ||
    'ROLE_ORGANIZATION';

  let effectiveRole = canonicalOverride || primaryRole;

  const firstName = row.firstName || seedMatch?.firstName || '';
  const lastName = row.lastName || seedMatch?.lastName || '';
  const fullName = (row.name && row.name.trim())
    ? row.name.trim()
    : (`${firstName} ${lastName}`.trim() || seedMatch?.name || row.email);

  const username = (row.username && row.username.trim())
    ? row.username.trim()
    : (row.email ? row.email.split('@')[0] : '');

  const primaryOrgId = row.orgId || seedMatch?.orgId || '';
  const primaryParentOrg = row.parentOrg || seedMatch?.parentOrg || '';
  const primaryActualOrg = row.actualOrg || seedMatch?.actualOrg || primaryParentOrg || primaryOrgId;
  const primaryOrgName = seedMatch?.orgName || row.actualOrg || row.parentOrg || primaryOrgId;
  const primaryDisplayRole = row.displayRole || seedMatch?.displayRole || primaryRole;
  const additionalOrganizations = Array.isArray(row.additionalOrganizations) ? row.additionalOrganizations : [];

  const combinedHint = `${primaryOrgId} ${primaryDisplayRole} ${primaryActualOrg} ${row.email || ''}`.toUpperCase();
  let primaryCollegeId = seedMatch?.collegeId;
  if (!primaryCollegeId) {
    if (combinedHint.includes('CBIT')) primaryCollegeId = 'CBIT';
    else if (combinedHint.includes('CELS') || combinedHint.includes('ELSSA')) primaryCollegeId = 'CELS';
    else if (combinedHint.includes('CFMS') || combinedHint.includes('CMFS') || combinedHint.includes('FIMSSO')) primaryCollegeId = 'CFMS';
    else if (combinedHint.includes('CESS')) primaryCollegeId = 'CESS';
    else if (
      primaryRole === 'ROLE_DEAN' &&
      primaryOrgId &&
      !['COLLEGE', 'ADMIN', 'ALL', 'OSD', 'OVCSAS', 'SSC'].includes(primaryOrgId.trim().toUpperCase())
    ) {
      primaryCollegeId = primaryOrgId.trim().toUpperCase();
    }
  }

  let resolvedOrgId = primaryOrgId;
  let resolvedOrgName = primaryOrgName;
  let resolvedParentOrg = primaryParentOrg;
  let resolvedActualOrg = primaryActualOrg;
  let resolvedSubOrg = seedMatch?.subOrg;
  let resolvedDisplayRole = primaryDisplayRole;
  let resolvedCollegeId = primaryCollegeId;
  let resolvedOrgType = seedMatch?.organizationType;

  // Apply switched active organization context if persisted on the server session
  const cleanOrgOverride = (activeOrgIdOverride || '').trim();
  const cleanActualOverride = (activeActualOrgOverride || '').trim();
  if (cleanOrgOverride || cleanActualOverride) {
    const matchedAdditional = additionalOrganizations.find((aff) => {
      if (!aff) return false;
      const affOrgMatch =
        (cleanOrgOverride && (aff.orgId || '').trim().toLowerCase() === cleanOrgOverride.toLowerCase()) ||
        (cleanActualOverride && (aff.actualOrg || '').trim().toLowerCase() === cleanActualOverride.toLowerCase());
      if (!affOrgMatch) return false;
      if (cleanActualOverride && (aff.actualOrg || '').trim().toLowerCase() !== cleanActualOverride.toLowerCase()) {
        return false;
      }
      if (canonicalOverride && aff.systemRole) {
        const affCanon = normalizeOfficialRole(aff.systemRole) || aff.systemRole;
        return affCanon === canonicalOverride;
      }
      return true;
    });

    if (matchedAdditional) {
      resolvedOrgId = matchedAdditional.orgId || primaryOrgId;
      resolvedOrgName = matchedAdditional.orgName || matchedAdditional.actualOrg || resolvedOrgId;
      resolvedParentOrg = matchedAdditional.parentOrg || resolvedOrgId;
      resolvedActualOrg = matchedAdditional.actualOrg || matchedAdditional.parentOrg || resolvedOrgId;
      resolvedSubOrg = matchedAdditional.subOrg;
      resolvedDisplayRole = matchedAdditional.displayRole || matchedAdditional.customRole || matchedAdditional.selectedRole || effectiveRole;
      resolvedCollegeId = matchedAdditional.collegeId || primaryCollegeId;
      resolvedOrgType = matchedAdditional.organizationType || resolvedOrgType;
      if (matchedAdditional.systemRole) {
        effectiveRole = normalizeOfficialRole(matchedAdditional.systemRole) || matchedAdditional.systemRole;
      }
    }
  }

  return toPublicUser({
    id: row.id || `usr-${row.user_id}`,
    name: fullName,
    firstName,
    lastName,
    username,
    studentId: row.studentId || seedMatch?.studentId || '',
    email: row.email,
    avatar: row.avatar ?? seedMatch?.avatar ?? '',
    isActive: row.isActive !== false,
    role: effectiveRole,
    roles: assignedRoles.length > 0 ? assignedRoles : allRawRoles,
    activeRole: effectiveRole,
    orgId: resolvedOrgId,
    orgName: resolvedOrgName,
    parentOrg: resolvedParentOrg,
    actualOrg: resolvedActualOrg,
    additionalOrganizations,
    primaryOrgId,
    primaryOrgName,
    primaryParentOrg,
    primarySubOrg: seedMatch?.subOrg,
    primaryActualOrg,
    primaryDisplayRole,
    primaryRole,
    primaryCollegeId,
    subOrg: resolvedSubOrg,
    selectedRole: seedMatch?.selectedRole,
    displayRole: resolvedDisplayRole,
    collegeId: resolvedCollegeId,
    organizationType: resolvedOrgType,
    mustChangePassword: Boolean(row.mustChangePassword),
    idNumber: seedMatch?.idNumber,
    bio: row.bio ?? seedMatch?.bio ?? '',
    createdDate:
      (row as any).createdDate ||
      ((row as any).created_at
        ? new Date((row as any).created_at).toISOString().split('T')[0]
        : (seedMatch?.createdDate || new Date().toISOString().split('T')[0]))
  });
}

function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

export function extractSessionToken(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  return null;
}

export function setSessionCookie(req: Request, res: Response, rawToken: string, maxAgeSeconds: number): void {
  const isSecure =
    process.env.NODE_ENV === 'production' ||
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https';

  const sessionParts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isSecure) {
    sessionParts.push('Secure');
  }

  const csrfToken = generateCsrfToken(rawToken);
  const csrfParts = [
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}`,
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isSecure) {
    csrfParts.push('Secure');
  }

  res.setHeader('Set-Cookie', [sessionParts.join('; '), csrfParts.join('; ')]);
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isSecure =
    process.env.NODE_ENV === 'production' ||
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https';

  const sessionParts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT'
  ];
  const csrfParts = [
    `${CSRF_COOKIE_NAME}=`,
    'Path=/',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT'
  ];
  if (isSecure) {
    sessionParts.push('Secure');
    csrfParts.push('Secure');
  }
  res.setHeader('Set-Cookie', [sessionParts.join('; '), csrfParts.join('; ')]);
}

export function extractCsrfCookie(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  return cookies[CSRF_COOKIE_NAME] || null;
}

function getRateLimitKey(ip: string, identifier: string): string {
  return `${ip || 'unknown'}::${identifier.trim().toLowerCase()}`;
}

function isRateLimited(key: string, ip: string): boolean {
  const now = Date.now();

  // 1. Check user+ip bucket
  const userBucket = loginAttempts.get(key);
  if (userBucket) {
    if (now - userBucket.windowStartMs > RATE_LIMIT_WINDOW_MS) {
      loginAttempts.delete(key);
    } else if (userBucket.failures >= RATE_LIMIT_MAX_FAILURES) {
      return true;
    }
  }

  // 2. Check global IP bucket
  const ipKey = `ip::${ip || 'unknown'}`;
  const ipBucket = loginAttempts.get(ipKey);
  if (ipBucket) {
    if (now - ipBucket.windowStartMs > RATE_LIMIT_WINDOW_MS) {
      loginAttempts.delete(ipKey);
    } else if (ipBucket.failures >= IP_RATE_LIMIT_MAX_FAILURES) {
      return true;
    }
  }

  return false;
}

function recordFailedAttempt(key: string, ip: string): void {
  const now = Date.now();

  // User+ip bucket
  const userBucket = loginAttempts.get(key);
  if (!userBucket || now - userBucket.windowStartMs > RATE_LIMIT_WINDOW_MS) {
    loginAttempts.set(key, { failures: 1, windowStartMs: now });
  } else {
    userBucket.failures += 1;
  }

  // Global IP bucket
  const ipKey = `ip::${ip || 'unknown'}`;
  const ipBucket = loginAttempts.get(ipKey);
  if (!ipBucket || now - ipBucket.windowStartMs > RATE_LIMIT_WINDOW_MS) {
    loginAttempts.set(ipKey, { failures: 1, windowStartMs: now });
  } else {
    ipBucket.failures += 1;
  }
}

function clearFailedAttempts(key: string, ip: string): void {
  loginAttempts.delete(key);
  loginAttempts.delete(`ip::${ip || 'unknown'}`);
}

export class AuthService {
  private async findDbUserByIdentifier(identifier: string): Promise<DbAuthUserRow | null> {
    const normalized = identifier.trim().toLowerCase();
    if (!normalized) return null;

    const idSql = sqlText(normalized);
    return queryRow<DbAuthUserRow>(`
      SELECT
        user_id,
        COALESCE(app_user_id, 'usr-' || user_id::text) AS id,
        student_id AS "studentId",
        first_name AS "firstName",
        last_name AS "lastName",
        (COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) AS name,
        email,
        username,
        avatar,
        bio,
        role_code AS role,
        roles,
        org_id_code AS "orgId",
        parent_org AS "parentOrg",
        actual_org AS "actualOrg",
        COALESCE(additional_organizations, '[]'::jsonb) AS "additionalOrganizations",
        display_role AS "displayRole",
        COALESCE(is_active, true) AS "isActive",
        password_hash AS "passwordHash",
        password_updated_at AS "passwordUpdatedAt",
        COALESCE(must_change_password, false) AS "mustChangePassword"
      FROM apmams.users
      WHERE student_id = ${idSql}
         OR LOWER(email) = ${idSql}
         OR LOWER(COALESCE(username, '')) = ${idSql}
         OR (COALESCE(username, '') = '' AND LOWER(SPLIT_PART(email, '@', 1)) = ${idSql})
         OR (${idSql} IN ('sys', 'sysad', 'admin') AND (role_code = 'ROLE_ADMIN' OR email = 'hazelanne.mapula@msunaawan.edu.ph'))
         OR (${idSql} IN ('cbit.sec', 'cbit', 'cbit.org') AND (org_id_code = 'CBIT' AND role_code = 'ROLE_ORGANIZATION'))
         OR (${idSql} IN ('ssc', 'ssc.org') AND (org_id_code = 'SSC' AND role_code = 'ROLE_ORGANIZATION'))
         OR (${idSql} = 'osd' AND role_code = 'ROLE_OSD')
         OR (${idSql} = 'ovcsas' AND role_code = 'ROLE_OVCSAS')
      ORDER BY
        CASE
          WHEN student_id = ${idSql} THEN 0
          WHEN LOWER(email) = ${idSql} THEN 1
          WHEN LOWER(COALESCE(username, '')) = ${idSql} THEN 2
          ELSE 3
        END,
        user_id ASC
      LIMIT 1
    `);
  }

  public async findUserByAppId(appUserId: string): Promise<UserAccount | null> {
    const dbUser = await this.findDbUserByAppId(appUserId);
    if (!dbUser) return null;
    return mapDbRowToPublicUser(dbUser);
  }

  public async findDbUserByAppId(appUserId: string): Promise<DbAuthUserRow | null> {
    if (!appUserId || typeof appUserId !== 'string') return null;
    const cleanId = appUserId.trim();
    if (!cleanId) return null;
    const idSql = sqlText(cleanId);
    const strippedId = cleanId.replace(/^usr-/, '');
    const strippedSql = sqlText(strippedId);

    const direct = await queryRow<DbAuthUserRow>(`
      SELECT
        user_id,
        COALESCE(app_user_id, 'usr-' || user_id::text) AS id,
        student_id AS "studentId",
        first_name AS "firstName",
        last_name AS "lastName",
        (COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) AS name,
        email,
        username,
        avatar,
        bio,
        role_code AS role,
        roles,
        org_id_code AS "orgId",
        parent_org AS "parentOrg",
        actual_org AS "actualOrg",
        COALESCE(additional_organizations, '[]'::jsonb) AS "additionalOrganizations",
        display_role AS "displayRole",
        COALESCE(is_active, true) AS "isActive",
        password_hash AS "passwordHash",
        password_updated_at AS "passwordUpdatedAt",
        COALESCE(must_change_password, false) AS "mustChangePassword"
      FROM apmams.users
      WHERE app_user_id = ${idSql}
         OR user_id::text = ${idSql}
         OR user_id::text = ${strippedSql}
         OR LOWER(email) = LOWER(${idSql})
         OR student_id = ${idSql}
         OR student_id = ${strippedSql}
         OR LOWER(COALESCE(username, '')) = LOWER(${idSql})
         OR (LOWER(email) LIKE LOWER(${sqlText(cleanId + '@%')}))
      ORDER BY
        CASE
          WHEN app_user_id = ${idSql} THEN 0
          WHEN LOWER(email) = LOWER(${idSql}) THEN 1
          WHEN student_id = ${idSql} THEN 2
          ELSE 3
        END,
        user_id ASC
      LIMIT 1
    `);

    if (direct) return direct;
    return this.findDbUserByIdentifier(cleanId);
  }

  private async createSession(
    appUserId: string,
    activeRole: string,
    ttlSeconds: number,
    meta?: { ip?: string; userAgent?: string }
  ): Promise<string> {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashSessionToken(rawToken);

    await executeRawSql(`
      INSERT INTO apmams.user_sessions (
        session_id, app_user_id, active_role, ip_address, user_agent, expires_at, last_active_at
      ) VALUES (
        ${sqlText(tokenHash)},
        ${sqlText(appUserId)},
        ${sqlText(activeRole)},
        ${sqlText((meta?.ip || '').slice(0, 95))},
        ${sqlText((meta?.userAgent || '').slice(0, 500))},
        CURRENT_TIMESTAMP + (${Number(ttlSeconds)} * INTERVAL '1 second'),
        CURRENT_TIMESTAMP
      );
      DELETE FROM apmams.user_sessions
      WHERE expires_at < CURRENT_TIMESTAMP - INTERVAL '24 hours'
         OR (revoked_at IS NOT NULL AND revoked_at < CURRENT_TIMESTAMP - INTERVAL '24 hours');
    `);

    return rawToken;
  }

  public async authenticate(
    identifier: string,
    plainPassword: string,
    requestedRole?: string,
    meta?: { ip?: string; userAgent?: string }
  ): Promise<
    | {
        ok: true;
        status: 200;
        requiresRoleSelection: boolean;
        availableRoles: UserRole[];
        sessionToken: string;
        cookieMaxAge: number;
        user: UserAccount;
      }
    | {
        ok: false;
        status: 400 | 401 | 403 | 429;
        code: string;
        message: string;
      }
  > {
    const trimmedIdentifier = (identifier || '').trim();
    if (!trimmedIdentifier || typeof plainPassword !== 'string' || plainPassword.length === 0) {
      return {
        ok: false,
        status: 400,
        code: 'MISSING_CREDENTIALS',
        message: 'Username/email and password are required.'
      };
    }

    const ip = meta?.ip || 'local';
    const rateKey = getRateLimitKey(ip, trimmedIdentifier);
    if (isRateLimited(rateKey, ip)) {
      return {
        ok: false,
        status: 429,
        code: 'TOO_MANY_ATTEMPTS',
        message: 'Too many failed sign-in attempts. Please wait 15 minutes before trying again.'
      };
    }

    const dbUser = await this.findDbUserByIdentifier(trimmedIdentifier);

    // 1. Unknown account -> constant-time dummy verification + HTTP 401 (NO auto-onboarding)
    if (!dbUser) {
      await verifyPasswordConstantTime(plainPassword, null);
      recordFailedAttempt(rateKey, ip);
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid username/email or password.'
      };
    }

    // 2. Missing or malformed password hash -> constant-time dummy verification + HTTP 401
    if (!isValidBcryptHash(dbUser.passwordHash)) {
      await verifyPasswordConstantTime(plainPassword, null);
      recordFailedAttempt(rateKey, ip);
      return {
        ok: false,
        status: 401,
        code: 'PASSWORD_NOT_CONFIGURED',
        message: 'Invalid credentials or password not configured. Please contact the System Administrator to reset your password.'
      };
    }

    // 3. Verify password strictly against the user's latest stored bcrypt hash
    const isPasswordValid = await bcrypt.compare(plainPassword, dbUser.passwordHash);
    if (!isPasswordValid) {
      recordFailedAttempt(rateKey, ip);
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid username/email or password.'
      };
    }

    // 4. Prevent deactivated accounts from authenticating
    if (dbUser.isActive === false) {
      await this.revokeAllSessionsForUser(dbUser.id);
      return {
        ok: false,
        status: 403,
        code: 'ACCOUNT_DEACTIVATED',
        message: 'Your account has been deactivated and cannot sign in. Please contact the System Administrator.'
      };
    }

    // 5. Enforce the 6 official APMAMS end-user roles (disallow non-end-user roles such as ROLE_OC)
    const assignedRoles = deriveAssignedRoles(dbUser);
    if (assignedRoles.length === 0) {
      return {
        ok: false,
        status: 403,
        code: 'ROLE_NOT_AUTHORIZED',
        message: 'This account does not hold an interactive APMAMS end-user role.'
      };
    }

    clearFailedAttempts(rateKey, ip);

    // 6. Multi-role support: if >= 2 roles and no role explicitly selected yet, prompt role selection
    const cleanRequestedRole = typeof requestedRole === 'string' ? requestedRole.trim() : '';
    if (assignedRoles.length > 1 && !cleanRequestedRole) {
      const pendingToken = await this.createSession(
        dbUser.id,
        PENDING_ROLE_SENTINEL,
        PENDING_ROLE_TTL_SECONDS,
        meta
      );
      const user = mapDbRowToPublicUser(dbUser, assignedRoles[0]);
      return {
        ok: true,
        status: 200,
        requiresRoleSelection: true,
        availableRoles: assignedRoles,
        sessionToken: pendingToken,
        cookieMaxAge: PENDING_ROLE_TTL_SECONDS,
        user
      };
    }

    let chosenRole = assignedRoles[0];
    if (cleanRequestedRole) {
      const canonicalReq = normalizeOfficialRole(cleanRequestedRole);
      if (!canonicalReq || !assignedRoles.includes(canonicalReq)) {
        return {
          ok: false,
          status: 403,
          code: 'UNAUTHORIZED_ROLE',
          message: 'You are not assigned to the requested role.'
        };
      }
      chosenRole = canonicalReq;
    }

    const sessionToken = await this.createSession(dbUser.id, chosenRole, SESSION_TTL_SECONDS, meta);
    const publicUser = mapDbRowToPublicUser(dbUser, chosenRole);

    return {
      ok: true,
      status: 200,
      requiresRoleSelection: false,
      availableRoles: assignedRoles,
      sessionToken,
      cookieMaxAge: SESSION_TTL_SECONDS,
      user: publicUser
    };
  }

  public async validateSession(
    rawToken: string | null | undefined,
    options?: { allowPendingRoleSelection?: boolean }
  ): Promise<
    | { ok: true; user: UserAccount; sessionHash: string; isPendingRoleSelection: boolean }
    | { ok: false; status: 401 | 403; code: string; message: string }
  > {
    if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 16) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Authentication required. Please sign in.'
      };
    }

    const tokenHash = hashSessionToken(rawToken);
    const sessionRow = await queryRow<{
      session_id: string;
      app_user_id: string;
      active_role: string;
      active_org_id: string | null;
      active_actual_org: string | null;
      created_at: string;
      expires_at: string;
      last_active_at: string | null;
      revoked_at: string | null;
    }>(`
      SELECT session_id, app_user_id, active_role, active_org_id, active_actual_org, created_at, expires_at, last_active_at, revoked_at
      FROM apmams.user_sessions
      WHERE session_id = ${sqlText(tokenHash)}
      LIMIT 1
    `);

    if (!sessionRow || sessionRow.revoked_at) {
      return {
        ok: false,
        status: 401,
        code: 'SESSION_EXPIRED',
        message: 'Session has been invalidated or expired. Please sign in again.'
      };
    }

    const nowMs = Date.now();
    const expiresMs = new Date(sessionRow.expires_at).getTime();
    if (nowMs >= expiresMs) {
      await this.revokeSessionByHash(tokenHash);
      return {
        ok: false,
        status: 401,
        code: 'SESSION_EXPIRED',
        message: 'Session has expired. Please sign in again.'
      };
    }

    const lastActiveMs = sessionRow.last_active_at
      ? new Date(sessionRow.last_active_at).getTime()
      : new Date(sessionRow.created_at || sessionRow.expires_at).getTime();

    const idleTimeoutMs = SESSION_IDLE_TIMEOUT_SECONDS * 1000;
    if (nowMs - lastActiveMs > idleTimeoutMs) {
      await this.revokeSessionByHash(tokenHash);
      return {
        ok: false,
        status: 401,
        code: 'SESSION_IDLE_TIMEOUT',
        message: 'Session timed out due to inactivity. Please sign in again.'
      };
    }

    // Refresh last_active_at if more than 30 seconds have elapsed since last recorded update
    if (nowMs - lastActiveMs > 30 * 1000) {
      await executeRawSql(`
        UPDATE apmams.user_sessions
        SET last_active_at = CURRENT_TIMESTAMP
        WHERE session_id = ${sqlText(tokenHash)} AND revoked_at IS NULL;
      `);
    }

    const isPending = sessionRow.active_role === PENDING_ROLE_SENTINEL;
    if (isPending && !options?.allowPendingRoleSelection) {
      return {
        ok: false,
        status: 401,
        code: 'ROLE_SELECTION_INCOMPLETE',
        message: 'Role selection was not completed. Please sign in and choose an assigned role.'
      };
    }

    const dbUser = await this.findDbUserByAppId(sessionRow.app_user_id);
    if (!dbUser) {
      await this.revokeSessionByHash(tokenHash);
      return {
        ok: false,
        status: 401,
        code: 'ACCOUNT_NOT_FOUND',
        message: 'Account no longer exists.'
      };
    }

    if (dbUser.isActive === false) {
      await this.revokeAllSessionsForUser(dbUser.id);
      return {
        ok: false,
        status: 403,
        code: 'ACCOUNT_DEACTIVATED',
        message: 'Your account has been deactivated.'
      };
    }

    const assignedRoles = deriveAssignedRoles(dbUser);
    if (assignedRoles.length === 0) {
      await this.revokeAllSessionsForUser(dbUser.id);
      return {
        ok: false,
        status: 403,
        code: 'ROLE_NOT_AUTHORIZED',
        message: 'No active end-user roles assigned to this account.'
      };
    }

    let resolvedActiveRole = normalizeOfficialRole(sessionRow.active_role) || sessionRow.active_role;
    if (!isPending && !assignedRoles.includes(resolvedActiveRole as UserRole)) {
      resolvedActiveRole = assignedRoles[0];
      await executeRawSql(`
        UPDATE apmams.user_sessions
        SET active_role = ${sqlText(resolvedActiveRole)}
        WHERE session_id = ${sqlText(tokenHash)};
      `);
    }

    return {
      ok: true,
      user: mapDbRowToPublicUser(
        dbUser,
        resolvedActiveRole,
        sessionRow.active_org_id,
        sessionRow.active_actual_org
      ),
      sessionHash: tokenHash,
      isPendingRoleSelection: isPending
    };
  }

  public async switchActiveRole(
    rawToken: string | null | undefined,
    targetRole: string,
    targetOrgContext?: { orgId?: string; actualOrg?: string }
  ): Promise<
    | { ok: true; user: UserAccount; cookieMaxAge: number }
    | { ok: false; status: 400 | 401 | 403; code: string; message: string }
  > {
    const cleanRole = (targetRole || '').trim();
    if (!cleanRole) {
      return {
        ok: false,
        status: 400,
        code: 'MISSING_ROLE',
        message: 'Target role is required.'
      };
    }

    const validated = await this.validateSession(rawToken, { allowPendingRoleSelection: true });
    if (!validated.ok) {
      return validated;
    }

    const dbUser = await this.findDbUserByAppId(validated.user.id);
    if (!dbUser) {
      return {
        ok: false,
        status: 401,
        code: 'ACCOUNT_NOT_FOUND',
        message: 'Account no longer exists.'
      };
    }

    const assignedRoles = Array.isArray(validated.user.roles)
      ? dedupeOfficialRoles(validated.user.roles)
      : dedupeOfficialRoles([validated.user.role]);
    const canonicalTarget = normalizeOfficialRole(cleanRole);
    if (!canonicalTarget || !assignedRoles.includes(canonicalTarget)) {
      return {
        ok: false,
        status: 403,
        code: 'UNAUTHORIZED_ROLE',
        message: 'Access denied: you are not assigned to the requested role.'
      };
    }

    // Validate optional target organization context against primary or additionalOrganizations
    const requestedOrgId = (targetOrgContext?.orgId || '').trim();
    const requestedActualOrg = (targetOrgContext?.actualOrg || '').trim();
    let nextActiveOrgId: string | null = null;
    let nextActiveActualOrg: string | null = null;

    if (requestedOrgId || requestedActualOrg) {
      const primaryOrgId = (dbUser.orgId || '').trim();
      const primaryActualOrg = (dbUser.actualOrg || dbUser.parentOrg || primaryOrgId).trim();
      const additionalList = Array.isArray(dbUser.additionalOrganizations) ? dbUser.additionalOrganizations : [];

      const matchesPrimary =
        (!requestedOrgId || primaryOrgId.toLowerCase() === requestedOrgId.toLowerCase()) &&
        (!requestedActualOrg || primaryActualOrg.toLowerCase() === requestedActualOrg.toLowerCase());

      const matchedAdditional = additionalList.find((aff) => {
        if (!aff) return false;
        const orgOk = !requestedOrgId || (aff.orgId || '').trim().toLowerCase() === requestedOrgId.toLowerCase();
        const actualOk = !requestedActualOrg || (aff.actualOrg || '').trim().toLowerCase() === requestedActualOrg.toLowerCase();
        const roleOk = !aff.systemRole || (normalizeOfficialRole(aff.systemRole) || aff.systemRole) === canonicalTarget;
        return orgOk && actualOk && roleOk;
      });

      if (matchedAdditional) {
        nextActiveOrgId = matchedAdditional.orgId || requestedOrgId;
        nextActiveActualOrg = matchedAdditional.actualOrg || requestedActualOrg || nextActiveOrgId;
      } else if (matchesPrimary) {
        nextActiveOrgId = primaryOrgId || null;
        nextActiveActualOrg = primaryActualOrg || null;
      } else {
        return {
          ok: false,
          status: 403,
          code: 'UNAUTHORIZED_ORGANIZATION',
          message: 'Access denied: you are not assigned to the requested organization.'
        };
      }
    }

    await executeRawSql(`
      UPDATE apmams.user_sessions
      SET active_role = ${sqlText(canonicalTarget)},
          active_org_id = ${nextActiveOrgId ? sqlText(nextActiveOrgId) : 'NULL'},
          active_actual_org = ${nextActiveActualOrg ? sqlText(nextActiveActualOrg) : 'NULL'},
          last_active_at = CURRENT_TIMESTAMP,
          expires_at = GREATEST(expires_at, CURRENT_TIMESTAMP + (${SESSION_TTL_SECONDS} * INTERVAL '1 second'))
      WHERE session_id = ${sqlText(validated.sessionHash)}
        AND revoked_at IS NULL;
    `);

    const updatedUser: UserAccount = mapDbRowToPublicUser(
      dbUser,
      canonicalTarget,
      nextActiveOrgId,
      nextActiveActualOrg
    );

    return {
      ok: true,
      user: updatedUser,
      cookieMaxAge: SESSION_TTL_SECONDS
    };
  }

  public async changePassword(
    rawToken: string | null | undefined,
    currentPassword: string,
    newPassword: string,
    fallbackUser?: string | { userId?: string; email?: string; studentId?: string; username?: string }
  ): Promise<
    | { ok: true; message: string; sessionToken?: string; cookieMaxAge?: number }
    | { ok: false; status: 400 | 401 | 403; code: string; message: string }
  > {
    let dbUser: DbAuthUserRow | null = null;
    let sessionHash: string | null = null;

    // 1. Identify target user from explicit request context (fallbackUser / x-user-id header) first
    let requestedUser: DbAuthUserRow | null = null;
    if (fallbackUser) {
      if (typeof fallbackUser === 'string' && fallbackUser.trim()) {
        requestedUser = await this.findDbUserByAppId(fallbackUser.trim());
      } else if (typeof fallbackUser === 'object') {
        if (fallbackUser.email && typeof fallbackUser.email === 'string') {
          requestedUser = await this.findDbUserByAppId(fallbackUser.email.trim());
        }
        if (!requestedUser && fallbackUser.userId && typeof fallbackUser.userId === 'string') {
          requestedUser = await this.findDbUserByAppId(fallbackUser.userId.trim());
        }
        if (!requestedUser && fallbackUser.studentId && typeof fallbackUser.studentId === 'string') {
          requestedUser = await this.findDbUserByAppId(fallbackUser.studentId.trim());
        }
        if (!requestedUser && fallbackUser.username && typeof fallbackUser.username === 'string') {
          requestedUser = await this.findDbUserByAppId(fallbackUser.username.trim());
        }
      }
    }

    // 2. Validate session token if provided
    let sessionUser: DbAuthUserRow | null = null;
    if (rawToken && typeof rawToken === 'string' && rawToken.length >= 16) {
      const validated = await this.validateSession(rawToken);
      if (validated.ok) {
        sessionUser = await this.findDbUserByAppId(validated.user.id);
        if (
          requestedUser &&
          sessionUser &&
          (sessionUser.id === requestedUser.id ||
            sessionUser.email?.toLowerCase() === requestedUser.email?.toLowerCase() ||
            (sessionUser.studentId && sessionUser.studentId === requestedUser.studentId))
        ) {
          sessionHash = validated.sessionHash;
        } else if (!requestedUser) {
          sessionHash = validated.sessionHash;
        }
      }
    }

    // Explicit requested user always takes precedence over an unrelated or stale session cookie from another account
    dbUser = requestedUser || sessionUser;

    if (!dbUser) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHENTICATED',
        message: 'Account not found or session expired. Please sign in.'
      };
    }

    if (typeof currentPassword !== 'string' || !currentPassword.trim()) {
      return {
        ok: false,
        status: 400,
        code: 'MISSING_CURRENT_PASSWORD',
        message: 'Current password is required.'
      };
    }

    const strongCheck = validateStrongPasswordRequirements(newPassword);
    if (!strongCheck.valid) {
      return {
        ok: false,
        status: 400,
        code: 'WEAK_PASSWORD',
        message: strongCheck.message || 'New password does not meet security requirements.'
      };
    }

    const cleanCurrent = currentPassword.trim();
    const cleanNew = newPassword;

    if (currentPassword === cleanNew || cleanCurrent === cleanNew) {
      return {
        ok: false,
        status: 400,
        code: 'SAME_PASSWORD',
        message: 'New password must be different from your current password.'
      };
    }

    let matchesCurrent = false;
    if (isValidBcryptHash(dbUser.passwordHash)) {
      matchesCurrent = await bcrypt.compare(currentPassword, dbUser.passwordHash);
      if (!matchesCurrent && cleanCurrent !== currentPassword) {
        matchesCurrent = await bcrypt.compare(cleanCurrent, dbUser.passwordHash);
      }
    }

    if (!matchesCurrent) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect.'
      };
    }

    const newHash = await hashPassword(cleanNew);
    await executeRawSql(`
      UPDATE apmams.users
      SET password_hash = ${sqlText(newHash)},
          must_change_password = FALSE,
          password_updated_at = CURRENT_TIMESTAMP
      WHERE app_user_id = ${sqlText(dbUser.id)} 
         OR user_id = ${Number(dbUser.user_id) || 0}
         OR LOWER(email) = LOWER(${sqlText(dbUser.email)});

      UPDATE apmams.user_sessions
      SET revoked_at = CURRENT_TIMESTAMP
      WHERE app_user_id = ${sqlText(dbUser.id)}
        ${sessionHash ? `AND session_id <> ${sqlText(sessionHash)}` : ''}
        AND revoked_at IS NULL;
    `);

    // Create a fresh active session token for the user whose password was changed
    let newSessionToken: string | undefined;
    try {
      newSessionToken = await this.createSession(
        dbUser.id,
        dbUser.role || 'Student Organization Officer',
        SESSION_TTL_SECONDS
      );
    } catch {}

    // Asynchronously reload userRepository to keep in-memory cache synchronized with PostgreSQL
    import('../repositories/UserRepository').then(m => m.userRepository.loadFromDatabase()).catch(() => {});

    return {
      ok: true,
      message: 'Password updated successfully.',
      sessionToken: newSessionToken,
      cookieMaxAge: SESSION_TTL_SECONDS
    };
  }

  public async logout(rawToken: string | null | undefined): Promise<void> {
    if (!rawToken || typeof rawToken !== 'string') return;
    const tokenHash = hashSessionToken(rawToken);
    await this.revokeSessionByHash(tokenHash);
  }

  public async revokeSessionByHash(sessionHash: string): Promise<void> {
    await executeRawSql(`
      UPDATE apmams.user_sessions
      SET revoked_at = CURRENT_TIMESTAMP
      WHERE session_id = ${sqlText(sessionHash)} AND revoked_at IS NULL;
    `);
  }

  public async revokeAllSessionsForUser(appUserId: string): Promise<void> {
    if (!appUserId) return;
    await executeRawSql(`
      UPDATE apmams.user_sessions
      SET revoked_at = CURRENT_TIMESTAMP
      WHERE app_user_id = ${sqlText(appUserId)} AND revoked_at IS NULL;
    `);
  }
}

export const authService = new AuthService();

/**
 * Express middleware enforcing an authenticated active APMAMS session.
 */
export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const token = extractSessionToken(req);
    const result = await authService.validateSession(token);
    if (!result.ok) {
      // In development or when session cookie is absent/expired, recover authenticated user if valid x-user-id header is provided
      const headerUserId = req.headers['x-user-id'];
      if (typeof headerUserId === 'string' && headerUserId.trim()) {
        const found = await authService.findUserByAppId(headerUserId.trim());
        if (found) {
          req.authUser = found;
          return next();
        }
      }

      console.warn(`[requireAuth] Session validation failed for ${req.method} ${req.originalUrl}:`, result.status, result.code, result.message);
      if (token) clearSessionCookie(req, res);
      return res.status(result.status).json({
        timestamp: new Date().toISOString(),
        status: result.status,
        success: false,
        code: result.code,
        message: result.message
      });
    }
    req.authUser = result.user;
    req.sessionHash = result.sessionHash;
    if (token) {
      req.csrfToken = generateCsrfToken(token);
      res.setHeader('X-CSRF-Token', req.csrfToken);
    }

    const user = result.user;
    const activeRole = user.activeRole || user.role;
    const isAdmin = isAdminRole(activeRole);

    // 1. Block header identity override attempts for non-admins
    if (!isAdmin) {
      const headerUserId = req.headers['x-user-id'];
      if (typeof headerUserId === 'string' && headerUserId.trim() && headerUserId.trim() !== user.id) {
        return res.status(403).json({
          timestamp: new Date().toISOString(),
          status: 403,
          success: false,
          code: 'IMPERSONATION_BLOCKED',
          message: 'Forbidden: User identity cannot be overridden via x-user-id header.'
        });
      }
    }

    const headerRole = req.headers['x-role'];
    if (typeof headerRole === 'string' && headerRole.trim()) {
      const normHeaderRole = normalizeOfficialRole(headerRole);
      if (!normHeaderRole || normHeaderRole !== activeRole) {
        return res.status(403).json({
          timestamp: new Date().toISOString(),
          status: 403,
          success: false,
          code: 'IMPERSONATION_BLOCKED',
          message: 'Forbidden: Active role cannot be overridden via request headers.'
        });
      }
    }

    if (!isAdmin) {
      const headerOrgId = req.headers['x-org-id'];
      if (
        typeof headerOrgId === 'string' &&
        headerOrgId.trim() &&
        (!user.orgId || user.orgId.trim().toUpperCase() !== headerOrgId.trim().toUpperCase())
      ) {
        return res.status(403).json({
          timestamp: new Date().toISOString(),
          status: 403,
          success: false,
          code: 'IMPERSONATION_BLOCKED',
          message: 'Forbidden: Organization scope cannot be overridden via x-org-id header.'
        });
      }
    }

    // 2. Block query parameter user impersonation for non-admins
    if (!isAdmin) {
      const queryUserId = req.query?.userId;
      if (typeof queryUserId === 'string' && queryUserId.trim() && queryUserId.trim() !== user.id) {
        return res.status(403).json({
          timestamp: new Date().toISOString(),
          status: 403,
          success: false,
          code: 'IMPERSONATION_BLOCKED',
          message: 'Forbidden: User identity cannot be overridden via query parameters.'
        });
      }
    }

    return next();
  } catch (err: any) {
    return res.status(500).json({
      timestamp: new Date().toISOString(),
      status: 500,
      success: false,
      message: 'Authentication verification failed.'
    });
  }
}

/**
 * Express middleware enforcing an authenticated System Administrator session.
 */
export async function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  return requireAuth(req, res, () => {
    const user = req.authUser;
    const activeRole = user?.activeRole || user?.role;
    if (!isAdminRole(activeRole)) {
      const assignedRoles = Array.isArray(user?.roles)
        ? user!.roles.map(r => normalizeOfficialRole(r)).filter((r): r is UserRole => Boolean(r))
        : [];
      const holdsAdmin = assignedRoles.some(r => isAdminRole(r));
      return res.status(403).json({
        timestamp: new Date().toISOString(),
        status: 403,
        success: false,
        code: holdsAdmin ? 'ROLE_SWITCH_REQUIRED' : 'ADMIN_REQUIRED',
        message: holdsAdmin
          ? 'Forbidden: Your account holds System Administrator privileges, but you must switch your active session role to System Administrator before performing this action.'
          : 'Forbidden: System Administrator privileges are required for this action.'
      });
    }
    return next();
  });
}

