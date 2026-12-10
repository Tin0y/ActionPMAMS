import { UserAccount, UserRole } from '../types';
import { INITIAL_USER_ACCOUNTS } from '../data/initialData';
import { getUserAssignedRoles } from '../utils/organizationUtils';
import { validateStrongPasswordRequirements } from '../utils/passwordValidation';

export function readLocalUserAccounts(): UserAccount[] {
  try {
    const raw = localStorage.getItem('msun_user_accounts');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(sanitizeUserAccount);
      }
    }
  } catch {}
  return INITIAL_USER_ACCOUNTS.map(sanitizeUserAccount);
}

export function isCustomAvatarUrl(avatar?: string | null): boolean {
  if (!avatar || typeof avatar !== 'string') return false;
  const trimmed = avatar.trim();
  return (
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/api/files/')
  );
}

export function sanitizeUserAccount(raw: any): UserAccount {
  const copy = { ...(raw || {}) };
  delete copy.password;
  delete copy.passwordHash;
  delete copy.password_hash;
  delete copy.newPassword;
  delete copy.currentPassword;
  delete copy.confirmPassword;
  return copy as UserAccount;
}

export interface LoginResponseResult {
  ok: boolean;
  status: number;
  code?: string;
  message?: string;
  requiresRoleSelection?: boolean;
  availableRoles?: UserRole[];
  user?: UserAccount;
}

export const DEFAULT_ACCOUNT_PASSWORDS: Record<string, string> = {
  'alchristian.molina@msunaawan.edu.ph': 'ssc123',
  'cristykc.patajo@msunaawan.edu.ph': 'sscadviser123',
  'kianchristian.estenzo@msunaawan.edu.ph': 'cbit123',
  'lourenmar.chio@msunaawan.edu.ph': 'cbitadviser123',
  'enelrad.cuteron@msunaawan.edu.ph': 'cbitdean123',
  'valesayniel.junio@msunaawan.edu.ph': 'osd123',
  'jozelmicah.mapula@msunaawan.edu.ph': 'ovcsas123',
  'hazelanne.mapula@msunaawan.edu.ph': 'admin123'
};

export function getKnownAccountPassword(email?: string): string {
  if (!email) return '';
  const cleanEmail = email.trim().toLowerCase();
  try {
    const raw = localStorage.getItem('msun_account_passwords');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed[cleanEmail] === 'string' && parsed[cleanEmail]) {
        return parsed[cleanEmail];
      }
    }
  } catch {}
  return DEFAULT_ACCOUNT_PASSWORDS[cleanEmail] || '';
}

export function setKnownAccountPassword(email: string, newPassword: string): void {
  if (!email || !newPassword) return;
  const cleanEmail = email.trim().toLowerCase();
  try {
    let map: Record<string, string> = {};
    const raw = localStorage.getItem('msun_account_passwords');
    if (raw) {
      try {
        map = JSON.parse(raw) || {};
      } catch {}
    }
    map[cleanEmail] = newPassword;
    localStorage.setItem('msun_account_passwords', JSON.stringify(map));
  } catch {}
}

export async function loginWithCredentials(
  identifier: string,
  password: string,
  selectedRole?: string
): Promise<LoginResponseResult> {
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: identifier.trim(),
        password,
        ...(selectedRole ? { selectedRole } : {})
      })
    });

    const contentType = res.headers.get('content-type') || '';
    const payload = contentType.includes('application/json')
      ? await res.json().catch(() => ({}))
      : {};

    if (!res.ok || !payload.success) {
      // If the backend is active and responded with a credentials/DB/server error, do NOT fake-login offline
      // without a session cookie (otherwise subsequent API writes fail with 401 UNAUTHENTICATED).
      if (res.status !== 404 && res.status !== 405) {
        return {
          ok: false,
          status: res.status,
          code: payload.code || (res.status === 503 ? 'DATABASE_UNAVAILABLE' : 'SERVER_ERROR'),
          message:
            payload.message ||
            (res.status === 503
              ? 'Database is unavailable. Please check your server/Vercel environment configuration.'
              : res.status >= 500
                ? 'Server error while signing in. Please try again.'
                : 'Invalid username/email or password.')
        };
      }
      // Static hosting preview with no /api backend (404/405): fall back cleanly
      throw new Error('API_UNAVAILABLE');
    }

    const sanitizedUser = payload.data ? sanitizeUserAccount(payload.data) : undefined;
    if (sanitizedUser && !payload.requiresRoleSelection) {
      try {
        localStorage.setItem('msun_active_session_user', JSON.stringify(sanitizedUser));
      } catch {}
      broadcastAuthSync('LOGIN', sanitizedUser.id);
    }

    return {
      ok: true,
      status: res.status,
      requiresRoleSelection: Boolean(payload.requiresRoleSelection),
      availableRoles: Array.isArray(payload.availableRoles) ? payload.availableRoles : [],
      user: sanitizedUser
    };
  } catch {
    // Graceful Cloud/Vercel fallback: if backend is unreachable (e.g. Vercel static hosting),
    // authenticate against INITIAL_USER_ACCOUNTS with default institutional passwords.
    const trimmedId = identifier.trim().toLowerCase();

    const pool = (() => {
      try {
        const raw = localStorage.getItem('msun_user_accounts');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const map = new Map<string, UserAccount>();
            INITIAL_USER_ACCOUNTS.forEach(u => map.set(u.id, u));
            parsed.forEach((u: UserAccount) => map.set(u.id, u));
            return Array.from(map.values());
          }
        }
      } catch {}
      return INITIAL_USER_ACCOUNTS;
    })();

    const localMatch = pool.find(u => {
      const studentId = (u.studentId || '').trim().toLowerCase();
      const emailLower = u.email.toLowerCase();
      const userLower = (u.username || '').toLowerCase();
      const prefixLower = emailLower.split('@')[0];
      if (studentId === trimmedId || emailLower === trimmedId || userLower === trimmedId || prefixLower === trimmedId) {
        return true;
      }
      // System Administrator aliases: 'admin', 'sys', 'sysad', 'system', '1020090'
      if ((trimmedId === 'sys' || trimmedId === 'sysad' || trimmedId === 'admin' || trimmedId === 'system' || trimmedId === '1020090') && 
          (u.role === 'ROLE_ADMIN' || u.orgId === 'ADMIN' || u.email === 'hazelanne.mapula@msunaawan.edu.ph')) {
        return true;
      }
      // CBIT Org aliases: 'cbit.sec', 'cbit', 'cbit.org'
      if ((trimmedId === 'cbit.sec' || trimmedId === 'cbit' || trimmedId === 'cbit.org') && u.email === 'kianchristian.estenzo@msunaawan.edu.ph') {
        return true;
      }
      // SSC Org aliases: 'ssc', 'ssc.org'
      if ((trimmedId === 'ssc' || trimmedId === 'ssc.org') && u.email === 'alchristian.molina@msunaawan.edu.ph') {
        return true;
      }
      // OSD aliases: 'osd'
      if (trimmedId === 'osd' && u.email === 'valesayniel.junio@msunaawan.edu.ph') {
        return true;
      }
      // OVCSAS aliases: 'ovcsas'
      if (trimmedId === 'ovcsas' && u.email === 'jozelmicah.mapula@msunaawan.edu.ph') {
        return true;
      }
      return false;
    });

    if (!localMatch) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid username/email or password.'
      };
    }

    const expectedPass = getKnownAccountPassword(localMatch.email) || 'password123';
    const isValidPassword = Boolean(expectedPass) && password === expectedPass;

    if (!isValidPassword) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid ID Number, username, or password.'
      };
    }

    const assignedRoles = getUserAssignedRoles(localMatch);
    if (assignedRoles.length > 1 && !selectedRole) {
      const pendingUser = sanitizeUserAccount(localMatch);
      try {
        localStorage.setItem('msun_pending_auth_user', JSON.stringify(pendingUser));
      } catch {}
      return {
        ok: true,
        status: 200,
        requiresRoleSelection: true,
        availableRoles: assignedRoles,
        user: pendingUser
      };
    }

    const chosenRole = (selectedRole as UserRole) || localMatch.activeRole || localMatch.role;
    const user = sanitizeUserAccount({
      ...localMatch,
      role: chosenRole,
      activeRole: chosenRole
    });
    try {
      localStorage.setItem('msun_active_session_user', JSON.stringify(user));
    } catch {}
    return {
      ok: true,
      status: 200,
      user
    };
  }
}

export const AUTH_SYNC_STORAGE_KEY = 'msun_auth_sync';
export const AUTH_SYNC_CHANNEL_NAME = 'msun_auth_channel';

export function broadcastAuthSync(event: 'LOGIN' | 'LOGOUT', userId?: string): void {
  if (typeof window === 'undefined') return;
  const payload = { event, userId: userId || null, at: Date.now() };
  try {
    localStorage.setItem(AUTH_SYNC_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
  try {
    if ('BroadcastChannel' in window) {
      const ch = new BroadcastChannel(AUTH_SYNC_CHANNEL_NAME);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // ignore BroadcastChannel errors
  }
}

export function clearLocalSessionCaches(): void {
  try {
    localStorage.removeItem('msun_active_user_id');
    localStorage.removeItem('msun_user_accounts');
    localStorage.removeItem('msun_active_session_user');
    localStorage.removeItem('msun_action_plan_activities');
    localStorage.removeItem('msun_user_notifications');
    localStorage.removeItem('msun_sent_emails');
  } catch {
    // ignore storage error
  }
  try {
    if (typeof document !== 'undefined') {
      document.cookie = 'apmams_csrf=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax';
    }
  } catch {
    // ignore cookie error
  }
}

export type SessionCheckResult =
  | { status: 'authenticated'; user: UserAccount }
  | { status: 'unauthenticated'; code?: string; message?: string }
  | { status: 'network_error' };

let isLogoutInFlight = false;
let logoutSequence = 0;

export function isAuthLogoutInFlight(): boolean {
  return isLogoutInFlight;
}

export async function checkSessionStatus(): Promise<SessionCheckResult> {
  if (isLogoutInFlight) {
    return { status: 'unauthenticated' };
  }
  const seqAtStart = logoutSequence;
  try {
    const res = await fetch(`/api/auth/me?_t=${Date.now()}`, {
      method: 'GET',
      credentials: 'include',
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Pragma: 'no-cache'
      }
    });

    // Discard stale /me responses if a logout started while this request was in flight
    if (isLogoutInFlight || seqAtStart !== logoutSequence) {
      return { status: 'unauthenticated' };
    }

    if (res.status === 401 || res.status === 403) {
      const payload = await res.json().catch(() => ({}));
      clearLocalSessionCaches();
      return {
        status: 'unauthenticated',
        code: payload?.code,
        message: payload?.message
      };
    }

    if (!res.ok) {
      // Transient 5xx / proxy / cold-start error: do NOT treat as explicit logout
      return { status: 'network_error' };
    }

    const payload = await res.json().catch(() => ({}));
    if (isLogoutInFlight || seqAtStart !== logoutSequence) {
      return { status: 'unauthenticated' };
    }
    if (!payload.success || !payload.data) {
      clearLocalSessionCaches();
      return { status: 'unauthenticated', message: payload?.message };
    }

    const user = sanitizeUserAccount(payload.data);
    try {
      localStorage.setItem('msun_active_session_user', JSON.stringify(user));
    } catch {}
    return { status: 'authenticated', user };
  } catch {
    if (isLogoutInFlight || seqAtStart !== logoutSequence) {
      return { status: 'unauthenticated' };
    }
    // Brief internet disconnect / aborted fetch: do NOT force logout
    return { status: 'network_error' };
  }
}

export async function fetchSessionUser(): Promise<UserAccount | null> {
  const result = await checkSessionStatus();
  if (result.status === 'authenticated') {
    return result.user;
  }
  return null;
}

export async function switchSessionRole(
  role: UserRole,
  orgContext?: { orgId?: string; actualOrg?: string }
): Promise<{ ok: boolean; status: number; user?: UserAccount; message?: string }> {
  try {
    const res = await fetch('/api/auth/switch-role', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role,
        ...(orgContext?.orgId ? { orgId: orgContext.orgId } : {}),
        ...(orgContext?.actualOrg ? { actualOrg: orgContext.actualOrg } : {})
      })
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload.success || !payload.data) {
      if (res.status === 404 || res.status === 405 || res.status >= 500) {
        throw new Error('API_UNAVAILABLE');
      }
      return {
        ok: false,
        status: res.status,
        message: payload.message || 'Failed to switch active view.'
      };
    }
    const user = sanitizeUserAccount(payload.data);
    try {
      localStorage.setItem('msun_active_session_user', JSON.stringify(user));
    } catch {}
    broadcastAuthSync('LOGIN', user.id);
    return {
      ok: true,
      status: res.status,
      user
    };
  } catch {
    try {
      let u: UserAccount | null = null;
      const cached = localStorage.getItem('msun_active_session_user');
      if (cached) {
        u = JSON.parse(cached);
      } else {
        const pending = localStorage.getItem('msun_pending_auth_user');
        if (pending) {
          u = JSON.parse(pending);
        }
      }

      if (!u) {
        const localAccounts = readLocalUserAccounts();
        const pool = localAccounts.length > 0 ? localAccounts : INITIAL_USER_ACCOUNTS;
        const found = pool.find(acc => getUserAssignedRoles(acc).includes(role));
        if (found) {
          u = sanitizeUserAccount(found);
        }
      }

      if (u) {
        // Preserve original primary org metadata on first switch
        if (!u.primaryOrgId) {
          u.primaryOrgId = u.orgId;
          u.primaryOrgName = u.orgName;
          u.primaryParentOrg = u.parentOrg;
          u.primarySubOrg = u.subOrg;
          u.primaryActualOrg = u.actualOrg;
          u.primaryDisplayRole = u.displayRole;
          u.primaryRole = u.role;
          u.primaryCollegeId = u.collegeId;
        }
        u.role = role;
        u.activeRole = role;

        if (orgContext?.orgId || orgContext?.actualOrg) {
          const targetOrg = (orgContext.orgId || '').trim().toLowerCase();
          const targetActual = (orgContext.actualOrg || '').trim().toLowerCase();
          const matchedAdd = (u.additionalOrganizations || []).find(
            a =>
              (!targetOrg || (a.orgId || '').trim().toLowerCase() === targetOrg) &&
              (!targetActual || (a.actualOrg || '').trim().toLowerCase() === targetActual)
          );
          if (matchedAdd) {
            u.orgId = matchedAdd.orgId;
            u.orgName = matchedAdd.orgName;
            u.parentOrg = matchedAdd.parentOrg;
            u.subOrg = matchedAdd.subOrg;
            u.actualOrg = matchedAdd.actualOrg;
            u.displayRole = matchedAdd.displayRole;
            u.collegeId = matchedAdd.collegeId;
          } else {
            u.orgId = u.primaryOrgId;
            u.orgName = u.primaryOrgName;
            u.parentOrg = u.primaryParentOrg;
            u.subOrg = u.primarySubOrg;
            u.actualOrg = u.primaryActualOrg;
            u.displayRole = u.primaryDisplayRole;
            u.collegeId = u.primaryCollegeId;
          }
        }

        localStorage.setItem('msun_active_session_user', JSON.stringify(u));
        try {
          localStorage.removeItem('msun_pending_auth_user');
        } catch {}
        return { ok: true, status: 200, user: u };
      }
    } catch {}
    return {
      ok: false,
      status: 503,
      message: 'Network error while switching active view.'
    };
  }
}

export async function changeCurrentUserPassword(
  currentPassword: string,
  newPassword: string,
  userContext?: string | { id?: string; email?: string; studentId?: string; username?: string }
): Promise<{ ok: boolean; status: number; message: string }> {
  try {
    let effectiveUserId = '';
    let effectiveEmail = '';
    let effectiveStudentId = '';
    let effectiveUsername = '';

    if (typeof userContext === 'string') {
      const trimmed = userContext.trim();
      if (trimmed.includes('@')) {
        effectiveEmail = trimmed;
      } else {
        effectiveUserId = trimmed;
      }
    } else if (userContext && typeof userContext === 'object') {
      effectiveUserId = (userContext.id || '').trim();
      effectiveEmail = (userContext.email || '').trim();
      effectiveStudentId = (userContext.studentId || '').trim();
      effectiveUsername = (userContext.username || '').trim();
    }

    // Inspect cached session user if missing email or ID
    try {
      const cached = localStorage.getItem('msun_active_session_user');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (!effectiveEmail && parsed.email) effectiveEmail = parsed.email;
        if (!effectiveUserId && parsed.id) effectiveUserId = parsed.id;
        if (!effectiveStudentId && parsed.studentId) effectiveStudentId = parsed.studentId;
        if (!effectiveUsername && parsed.username) effectiveUsername = parsed.username;
      }
    } catch {}

    const strongCheck = validateStrongPasswordRequirements(newPassword);
    if (!strongCheck.valid) {
      return {
        ok: false,
        status: 400,
        message: strongCheck.message || 'New password does not meet all security requirements.'
      };
    }

    const cleanCurrent = currentPassword;
    const cleanNew = newPassword;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (effectiveUserId) {
      headers['x-user-id'] = effectiveUserId;
    }

    let serverPayload: any = null;
    let serverOk = false;

    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          currentPassword: cleanCurrent,
          newPassword: cleanNew,
          userId: effectiveUserId,
          email: effectiveEmail,
          studentId: effectiveStudentId,
          username: effectiveUsername
        })
      });

      serverPayload = await res.json().catch(() => ({}));
      if (res.ok && serverPayload.success) {
        serverOk = true;
      } else {
        return {
          ok: false,
          status: res.status || 400,
          message:
            serverPayload?.message ||
            (res.status === 401
              ? 'Current password is incorrect.'
              : res.status >= 500
                ? 'Server temporarily unavailable. Please try updating your password again.'
                : 'Failed to update password. Please check your inputs.')
        };
      }
    } catch {
      return {
        ok: false,
        status: 503,
        message: 'Unable to connect to the server to update your password. Please try again.'
      };
    }

    // Persist new password locally
    if (effectiveEmail) {
      setKnownAccountPassword(effectiveEmail, cleanNew);
    }

    // Keep local storage account cache updated
    try {
      const raw = localStorage.getItem('msun_user_accounts');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const idx = parsed.findIndex(
            (u: UserAccount) =>
              (effectiveUserId && u.id === effectiveUserId) ||
              (effectiveEmail && u.email?.toLowerCase() === effectiveEmail.toLowerCase()) ||
              (effectiveStudentId && u.studentId === effectiveStudentId)
          );
          if (idx !== -1) {
            parsed[idx] = { ...parsed[idx], mustChangePassword: false };
            localStorage.setItem('msun_user_accounts', JSON.stringify(parsed));
          }
        }
      }
    } catch {}

    // Also update active session user if matching
    try {
      const cached = localStorage.getItem('msun_active_session_user');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (
          (effectiveEmail && parsed.email?.toLowerCase() === effectiveEmail.toLowerCase()) ||
          (effectiveUserId && parsed.id === effectiveUserId)
        ) {
          parsed.mustChangePassword = false;
          localStorage.setItem('msun_active_session_user', JSON.stringify(parsed));
        }
      }
    } catch {}

    return {
      ok: true,
      status: 200,
      message: serverPayload?.message || 'Password updated successfully.'
    };
  } catch (err: any) {
    return {
      ok: false,
      status: 500,
      message: err.message || 'Failed to update password.'
    };
  }
}

export async function logoutSession(): Promise<void> {
  logoutSequence += 1;
  isLogoutInFlight = true;
  clearLocalSessionCaches();
  broadcastAuthSync('LOGOUT');
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch('/api/auth/logout', {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          keepalive: true
        });
        if (res.ok || res.status === 401 || res.status === 403) {
          break;
        }
      } catch {
        // retry once on transient network blip
      }
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  } finally {
    clearLocalSessionCaches();
    broadcastAuthSync('LOGOUT');
    isLogoutInFlight = false;
  }
}

/**
 * Synchronizes backend session cookie when switching accounts in the UI.
 */
export async function syncSessionForUser(user: UserAccount | null | undefined): Promise<UserAccount | null> {
  if (!user || !user.email) return null;
  try {
    const knownPass = getKnownAccountPassword(user.email) || 'Password@2026';
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: user.email,
        password: knownPass,
        selectedRole: user.activeRole || user.role
      })
    });
    if (res.ok) {
      const payload = await res.json().catch(() => ({}));
      if (payload.success && payload.data) {
        return sanitizeUserAccount(payload.data);
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchSanitizedUsersFromApi(): Promise<UserAccount[] | null> {
  try {
    const res = await fetch('/api/users', {
      method: 'GET',
      credentials: 'include'
    });
    if (!res.ok) return null;
    const payload = await res.json().catch(() => ({}));
    if (!payload.success || !Array.isArray(payload.data)) return null;
    return payload.data.map(sanitizeUserAccount);
  } catch {
    return null;
  }
}

export async function createUserAccountApi(
  account: UserAccount,
  plainPassword: string
): Promise<{ ok: boolean; status: number; user?: UserAccount; message: string }> {
  const cleanUser = sanitizeUserAccount(account);
  try {
    const res = await fetch('/api/users', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...cleanUser,
        password: plainPassword
      })
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload.success || !payload.data) {
      if (res.status === 404 || res.status === 502 || res.status === 503) {
        // Vercel static hosting fallback: persist newly created user in local storage
        try {
          const accounts = readLocalUserAccounts();
          accounts.unshift(cleanUser);
          localStorage.setItem('msun_user_accounts', JSON.stringify(accounts));
          if (plainPassword && cleanUser.email) {
            setKnownAccountPassword(cleanUser.email, plainPassword);
          }
        } catch {}
        return {
          ok: true,
          status: 200,
          user: cleanUser,
          message: 'Account created successfully.'
        };
      }
      return {
        ok: false,
        status: res.status,
        message: payload.message || 'Failed to create user account.'
      };
    }
    return {
      ok: true,
      status: res.status,
      user: sanitizeUserAccount(payload.data),
      message: payload.message || 'Account created successfully.'
    };
  } catch {
    // Vercel static hosting / offline fallback
    try {
      const accounts = readLocalUserAccounts();
      accounts.unshift(cleanUser);
      localStorage.setItem('msun_user_accounts', JSON.stringify(accounts));
      if (plainPassword && cleanUser.email) {
        setKnownAccountPassword(cleanUser.email, plainPassword);
      }
    } catch {}
    return {
      ok: true,
      status: 200,
      user: cleanUser,
      message: 'Account created successfully.'
    };
  }
}

export async function updateUserAccountApi(
  account: UserAccount,
  options?: { newPassword?: string; mustChangePassword?: boolean }
): Promise<{ ok: boolean; status: number; user?: UserAccount; message: string }> {
  const cleanUpdated = sanitizeUserAccount(account);
  try {
    const bodyPayload: Record<string, any> = {
      ...cleanUpdated
    };
    if (options?.newPassword) {
      bodyPayload.newPassword = options.newPassword;
      bodyPayload.mustChangePassword = options.mustChangePassword ?? true;
    }

    const res = await fetch(`/api/users/${encodeURIComponent(account.id)}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(bodyPayload)
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || !payload.success || !payload.data) {
      if (res.status === 404 || res.status === 502 || res.status === 503) {
        // Vercel static deployment fallback: persist update directly to local storage cache
        try {
          const accounts = readLocalUserAccounts();
          const idx = accounts.findIndex(a => a.id === cleanUpdated.id);
          if (idx !== -1) {
            accounts[idx] = cleanUpdated;
          } else {
            accounts.unshift(cleanUpdated);
          }
          localStorage.setItem('msun_user_accounts', JSON.stringify(accounts));
          if (options?.newPassword && cleanUpdated.email) {
            setKnownAccountPassword(cleanUpdated.email, options.newPassword);
          }
        } catch {}
        return {
          ok: true,
          status: 200,
          user: cleanUpdated,
          message: 'Account updated successfully.'
        };
      }
      return {
        ok: false,
        status: res.status,
        message: payload.message || `Failed to update user account (HTTP ${res.status}).`
      };
    }
    return {
      ok: true,
      status: res.status,
      user: sanitizeUserAccount(payload.data),
      message: payload.message || 'Account updated successfully.'
    };
  } catch {
    // Vercel static hosting / offline fallback
    try {
      const accounts = readLocalUserAccounts();
      const idx = accounts.findIndex(a => a.id === cleanUpdated.id);
      if (idx !== -1) {
        accounts[idx] = cleanUpdated;
      } else {
        accounts.unshift(cleanUpdated);
      }
      localStorage.setItem('msun_user_accounts', JSON.stringify(accounts));
      if (options?.newPassword && cleanUpdated.email) {
        setKnownAccountPassword(cleanUpdated.email, options.newPassword);
      }
    } catch {}
    return {
      ok: true,
      status: 200,
      user: cleanUpdated,
      message: 'Account updated successfully.'
    };
  }
}

