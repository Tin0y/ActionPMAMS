import { Router, Response } from 'express';
import { emailService, EmailDispatchOptions } from '../services/EmailService';
import { query, sqlText } from '../database';
import {
  AuthenticatedRequest,
  isAdminRole,
  requireAdmin,
  requireAuth
} from '../services/AuthService';
import { getActiveSessionRole, rejectImpersonationAttempt } from '../services/AuthorizationService';
import {
  CreateNotificationInput,
  notificationRepository,
  NotificationRow
} from '../repositories/NotificationRepository';

export const notificationController = Router();

// Protect all notification routes with authenticated session
notificationController.use(requireAuth);

// Store connected SSE clients for real-time broadcast
interface SSEClient {
  id: string;
  res: Response;
  userId?: string;
  orgId?: string;
}

const sseClients: Map<string, SSEClient> = new Map();

/**
 * GET /api/notifications/stream
 * Server-Sent Events (SSE) endpoint providing live real-time notification push to authenticated clients
 */
notificationController.get('/stream', (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  // Vercel Serverless Functions cannot hold persistent SSE streams across lambdas;
  // exit immediately so clients switch cleanly to periodic /api/notifications polling without 504 timeouts.
  if (process.env.VERCEL) {
    return res.status(204).end();
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive'
  });

  const clientId = `client-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  // Derives client identity exclusively from the authenticated server session
  const userId = req.authUser?.id;
  const orgId = req.authUser?.orgId;

  sseClients.set(clientId, { id: clientId, res, userId, orgId });

  // Send initial connection acknowledgement
  res.write(`data: ${JSON.stringify({ type: 'CONNECTED', clientId, timestamp: new Date().toISOString() })}\n\n`);

  // Keep-alive heartbeat every 25 seconds to prevent browser timeouts
  const heartbeat = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(heartbeat);
      sseClients.delete(clientId);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients.delete(clientId);
  });
});

/**
 * Broadcasts a real-time event to connected SSE clients
 */
export function broadcastNotification(event: {
  type: 'APPROVAL' | 'SUBMISSION' | 'DEFERRAL' | 'SYSTEM';
  title: string;
  message: string;
  activityId?: string;
  activityTitle?: string;
  actorName?: string;
  actorRole?: string;
  targetOrgId?: string;
  targetUserId?: string;
  timestamp: string;
  emailId?: string;
  gmailComposeUrl?: string;
}) {
  const payload = JSON.stringify({ type: 'NOTIFICATION', data: event });

  sseClients.forEach((client) => {
    try {
      // Check if client matches target org, user, or is global
      if (
        (!event.targetOrgId && !event.targetUserId) ||
        (event.targetOrgId && client.orgId && client.orgId.toUpperCase() === event.targetOrgId.toUpperCase()) ||
        (event.targetUserId && client.userId === event.targetUserId) ||
        (!client.orgId && !client.userId)
      ) {
        client.res.write(`data: ${payload}\n\n`);
      }
    } catch {
      sseClients.delete(client.id);
    }
  });
}

export interface EmailRecipient {
  email: string;
  name: string;
}

/**
 * Fetches all active System Administrator accounts from PostgreSQL so every
 * system notification and email also notifies administrators.
 */
async function resolveAdminRecipients(): Promise<EmailRecipient[]> {
  try {
    const dbAdmins = await query<{ email: string; full_name: string }>(
      `SELECT email, TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) AS full_name
       FROM apmams.users
       WHERE COALESCE(is_active, true) = true
         AND COALESCE(email, '') <> ''
         AND (
           UPPER(COALESCE(role_code, '')) IN ('ROLE_ADMIN', 'SYSTEM ADMINISTRATOR', 'SYSAD')
           OR UPPER(COALESCE(roles::text, '')) LIKE '%ROLE_ADMIN%'
           OR UPPER(COALESCE(roles::text, '')) LIKE '%SYSTEM ADMINISTRATOR%'
         )
       LIMIT 10`
    );
    return dbAdmins
      .map((u) => ({
        email: (u.email || '').trim(),
        name: (u.full_name || '').trim() || 'System Administrator'
      }))
      .filter((u) => Boolean(u.email));
  } catch (err) {
    console.warn('[NotificationController] Admin recipient lookup failed:', err);
    return [];
  }
}

/**
 * Resolves live recipient emails from PostgreSQL for a notification target,
 * always appending active System Administrators (deduplicated by email).
 */
async function resolveNotificationRecipients(target: {
  toEmail?: string;
  toName?: string;
  targetOrgId?: string;
  targetRole?: string;
  targetUserId?: string;
  includeAdmins?: boolean;
}): Promise<EmailRecipient[]> {
  const recipients: EmailRecipient[] = [];
  const seenEmails = new Set<string>();

  const addRecipient = (email?: string | null, name?: string | null) => {
    const cleanEmail = (email || '').trim();
    if (!cleanEmail) return;
    const key = cleanEmail.toLowerCase();
    if (seenEmails.has(key)) return;
    seenEmails.add(key);
    recipients.push({ email: cleanEmail, name: (name || '').trim() || 'MSUN User' });
  };

  if (target.targetUserId && target.targetUserId.trim()) {
    try {
      const dbUser = await query<{ email: string; full_name: string }>(
        `SELECT email, TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) AS full_name
         FROM apmams.users
         WHERE COALESCE(is_active, true) = true
           AND COALESCE(email, '') <> ''
           AND (app_user_id = ${sqlText(target.targetUserId.trim())} OR user_id::text = ${sqlText(target.targetUserId.trim())})
         LIMIT 2`
      );
      for (const u of dbUser) {
        addRecipient(u.email, u.full_name || target.toName);
      }
    } catch (dbErr) {
      console.warn('[NotificationController] DB userId recipient lookup fallback:', dbErr);
    }
  }

  if (target.targetOrgId || target.targetRole) {
    const conditions: string[] = ['COALESCE(is_active, true) = true', "COALESCE(email, '') <> ''"];
    if (target.targetOrgId && target.targetOrgId.trim()) {
      conditions.push(`UPPER(COALESCE(org_id_code, '')) = UPPER(${sqlText(target.targetOrgId.trim())})`);
    }
    if (target.targetRole && target.targetRole.trim()) {
      const cleanRole = target.targetRole.trim().toUpperCase();
      conditions.push(`(UPPER(COALESCE(role_code, '')) = ${sqlText(cleanRole)} OR UPPER(COALESCE(roles::text, '')) LIKE ${sqlText(`%${cleanRole}%`)})`);
    }
    try {
      const dbUsers = await query<{ email: string; full_name: string }>(
        `SELECT email, TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) AS full_name FROM apmams.users WHERE ${conditions.join(' AND ')} LIMIT 10`
      );
      for (const u of dbUsers) {
        addRecipient(u.email, u.full_name || target.toName);
      }
    } catch (dbErr) {
      console.warn('[NotificationController] DB recipient lookup fallback:', dbErr);
    }
  }

  if (recipients.length === 0 && target.toEmail) {
    addRecipient(target.toEmail, target.toName);
  }

  if (target.includeAdmins !== false) {
    const admins = await resolveAdminRecipients();
    for (const admin of admins) {
      addRecipient(admin.email, admin.name);
    }
  }

  return recipients;
}

/**
 * Dispatches emails for a persisted system notification item to all matching
 * recipients plus active System Administrators.
 */
async function dispatchEmailsForNotificationItem(
  item: CreateNotificationInput,
  fallbackActor?: { name?: string; role?: string }
): Promise<void> {
  const recipients = await resolveNotificationRecipients({
    targetOrgId: item.targetOrgId,
    targetRole: item.targetRole,
    targetUserId: item.userId,
    includeAdmins: true
  });
  if (recipients.length === 0) return;

  const eventType: 'APPROVAL' | 'SUBMISSION' | 'DEFERRAL' | 'SYSTEM' =
    item.type === 'APPROVAL' || item.type === 'SUBMISSION' || item.type === 'DEFERRAL'
      ? item.type
      : 'SYSTEM';

  const statusBadge =
    eventType === 'APPROVAL'
      ? 'Approved'
      : eventType === 'SUBMISSION'
        ? 'Submitted'
        : eventType === 'DEFERRAL'
          ? 'Deferred'
          : 'System Update';

  await Promise.allSettled(
    recipients.map((recipient) =>
      emailService.sendEmailNotification({
        toEmail: recipient.email,
        toName: recipient.name,
        subject: `[MSUN APMAMS] ${item.title}`,
        previewText: item.message,
        activityId: item.activityId,
        activityTitle: item.activityTitle || item.title,
        stageName: item.stageName || 'System Activity & Audit Log',
        actorName: item.actorName || fallbackActor?.name || 'MSUN User',
        actorRole: item.actorRole || fallbackActor?.role || 'System User',
        remarks: item.message,
        statusBadge,
        eventType
      })
    )
  );
}

/**
 * Persists a system notification to PostgreSQL, broadcasts it via SSE, and
 * fires corresponding email notifications (always copying System Administrators).
 */
export async function emitSystemNotificationWithEmail(params: {
  type?: 'APPROVAL' | 'SUBMISSION' | 'DEFERRAL' | 'SYSTEM';
  title: string;
  message: string;
  activityId?: string;
  activityTitle?: string;
  stageName?: string;
  actorName: string;
  actorRole: string;
  targetOrgId?: string;
  targetRole?: string;
  targetUserId?: string;
}): Promise<void> {
  const now = new Date().toISOString();
  const id = `notif-sys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const item: CreateNotificationInput = {
    id,
    userId: params.targetUserId,
    targetOrgId: params.targetOrgId,
    targetRole: params.targetRole || 'ROLE_ADMIN',
    type: params.type || 'SYSTEM',
    title: params.title,
    message: params.message,
    activityId: params.activityId,
    activityTitle: params.activityTitle || params.title,
    stageName: params.stageName || 'System Change',
    actorName: params.actorName,
    actorRole: params.actorRole,
    timestamp: now,
    isRead: false
  };

  try {
    await notificationRepository.createMany([item]);
  } catch (err) {
    console.warn('[NotificationController] Failed to persist system notification:', err);
  }

  broadcastNotification({
    type: item.type as 'APPROVAL' | 'SUBMISSION' | 'DEFERRAL' | 'SYSTEM',
    title: item.title,
    message: item.message,
    activityId: item.activityId,
    activityTitle: item.activityTitle,
    actorName: item.actorName,
    actorRole: item.actorRole,
    targetOrgId: item.targetOrgId,
    targetUserId: item.userId,
    timestamp: now
  });

  try {
    await dispatchEmailsForNotificationItem(item, {
      name: params.actorName,
      role: params.actorRole
    });
  } catch (err) {
    console.warn('[NotificationController] Failed to dispatch system notification email:', err);
  }
}

/**
 * POST /api/notifications/send-email
 * Dispatches an external notification via Gmail (always copying active System Administrators)
 */
notificationController.post('/send-email', async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  try {
    const payload = req.body as EmailDispatchOptions & { targetOrgId?: string; targetRole?: string };

    if ((!payload.toEmail && !payload.targetOrgId && !payload.targetRole) || !payload.subject || !payload.activityTitle) {
      return res.status(400).json({
        success: false,
        message: 'toEmail (or targetOrgId/targetRole), subject, and activityTitle are required fields.'
      });
    }

    const recipients = await resolveNotificationRecipients({
      toEmail: payload.toEmail,
      toName: payload.toName,
      targetOrgId: payload.targetOrgId,
      targetRole: payload.targetRole,
      includeAdmins: true
    });

    const results = [];
    for (const recipient of recipients) {
      const r = await emailService.sendEmailNotification({
        ...payload,
        toEmail: recipient.email,
        toName: recipient.name
      });
      results.push(r);
    }
    const result = results[0];

    return res.status(200).json({
      success: true,
      message: result?.method === 'GMAIL_SMTP'
        ? `Official email dispatched automatically via SMTP to ${recipients.map(r => r.email).join(', ')}`
        : `Email notification logged and queued. Direct compose link ready.`,
      data: result
    });
  } catch (error: any) {
    console.error('[NotificationController] Failed to send email:', error);
    return res.status(500).json({
      success: false,
      message: error?.message || 'Internal server error dispatching email.'
    });
  }
});

/**
 * POST /api/notifications/test-email
 * Sends a test email to verify SMTP configuration
 */
notificationController.post('/test-email', async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  try {
    const toEmail = req.body?.toEmail || req.authUser?.email || 'hazelanne.mapula@msunaawan.edu.ph';
    const toName = req.body?.toName || req.authUser?.name || 'MSUN Administrator';

    const result = await emailService.sendEmailNotification({
      toEmail,
      toName,
      subject: '[MSUN APMAMS] Automated Email System Verification',
      previewText: 'This is a test verification email from Mindanao State University at Naawan APMAMS.',
      activityTitle: 'Automated Notification System Diagnostics',
      stageName: 'System Health Check',
      actorName: req.authUser?.name || 'System Admin',
      actorRole: 'System Administrator',
      remarks: 'Automated email notification transport verified.',
      statusBadge: 'Verified',
      eventType: 'SYSTEM'
    });

    return res.status(200).json({
      success: true,
      message: result.method === 'GMAIL_SMTP' 
        ? `Test email sent successfully via SMTP to ${toEmail}!` 
        : `SMTP not configured in .env. Test notification logged.`,
      data: result
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      message: err?.message || 'Failed to dispatch test email.'
    });
  }
});

/**
 * POST /api/notifications/broadcast
 * Broadcasts a real-time notification across the website and optionally sends an external Gmail
 */
notificationController.post('/broadcast', async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  try {
    const { notification, email } = req.body;

    if (!notification || !notification.title) {
      return res.status(400).json({
        success: false,
        message: 'Notification object is required.'
      });
    }

    let emailResult = null;
    if (email && email.toEmail) {
      const recipients = await resolveNotificationRecipients({
        toEmail: email.toEmail,
        toName: email.toName,
        targetOrgId: notification.targetOrgId,
        targetRole: notification.targetRole,
        includeAdmins: true
      });
      const results = await Promise.allSettled(
        recipients.map((recipient) =>
          emailService.sendEmailNotification({
            ...email,
            toEmail: recipient.email,
            toName: recipient.name
          })
        )
      );
      const firstFulfilled = results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any> | undefined;
      emailResult = firstFulfilled?.value || null;
    } else {
      void dispatchEmailsForNotificationItem(
        {
          id: notification.id || `notif-bc-${Date.now()}`,
          type: notification.type || 'SYSTEM',
          title: notification.title,
          message: notification.message || notification.title,
          activityId: notification.activityId,
          activityTitle: notification.activityTitle || notification.title,
          actorName: req.authUser?.name || notification.actorName,
          actorRole: req.authUser?.activeRole || req.authUser?.role || notification.actorRole,
          targetOrgId: notification.targetOrgId,
          targetRole: notification.targetRole,
          userId: notification.userId
        },
        { name: req.authUser?.name, role: req.authUser?.activeRole || req.authUser?.role }
      );
    }

    const actor = req.authUser;
    // Broadcast over SSE to all live clients
    broadcastNotification({
      type: notification.type || 'SYSTEM',
      title: notification.title,
      message: notification.message,
      activityId: notification.activityId,
      activityTitle: notification.activityTitle,
      actorName: actor?.name || notification.actorName,
      actorRole: actor?.activeRole || actor?.role || notification.actorRole,
      targetOrgId: notification.targetOrgId,
      targetUserId: notification.userId,
      timestamp: notification.timestamp || new Date().toISOString(),
      emailId: notification.emailId,
      gmailComposeUrl: emailResult?.gmailWebComposeUrl
    });

    return res.status(200).json({
      success: true,
      message: 'Real-time notification broadcasted successfully.',
      connectedClientsCount: sseClients.size,
      emailResult
    });
  } catch (error: any) {
    console.error('[NotificationController] Broadcast error:', error);
    return res.status(500).json({
      success: false,
      message: error?.message || 'Error broadcasting notification.'
    });
  }
});

/**
 * GET /api/notifications/status
 * Restricted to System Administrator
 */
notificationController.get('/status', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;

  return res.status(200).json({
    status: 'ONLINE',
    connectedRealtimeClients: sseClients.size,
    gmail: emailService.getStatus()
  });
});

const COLLEGE_AFFILIATED_ORGS: Record<string, string[]> = {
  CBIT: ['CBIT', 'CBIT-SC', 'BITS', 'JPIA', 'YMS', 'JPMAP', 'MESO'],
  CELS: ['CELS', 'ELSSA', 'BIO', 'PSYCH', 'ELS'],
  CFMS: ['CFMS', 'CMFS', 'FIMSSO', 'FISH', 'AQUA'],
  CESS: ['CESS', 'EDUC']
};

function orgBelongsToCollege(targetOrgId: string, collegeId: string): boolean {
  const target = targetOrgId.trim().toUpperCase();
  const college = collegeId.trim().toUpperCase();
  if (!target || !college) return false;
  if (target === college || target.startsWith(college)) return true;
  const list = COLLEGE_AFFILIATED_ORGS[college];
  return Array.isArray(list) ? list.includes(target) : false;
}

function isNotificationVisibleToUser(notif: NotificationRow, user: NonNullable<AuthenticatedRequest['authUser']>): boolean {
  const role = (user.activeRole || user.role || '').trim();
  const upperRole = role.toUpperCase();
  const isTaggedNotification =
    notif.id.startsWith('notif-tag-') || (notif.title || '').includes('Tagged in Event');

  if (upperRole === 'ROLE_ADMIN' || upperRole === 'SYSTEM ADMINISTRATOR') {
    return !isTaggedNotification;
  }

  if (isTaggedNotification && (
    upperRole === 'ROLE_ADVISER' || upperRole.includes('ADVISER') ||
    upperRole === 'ROLE_DEAN' || upperRole.includes('DEAN') ||
    upperRole === 'ROLE_OSD' || upperRole.includes('OSD') || upperRole.includes('STUDENT DEVELOPMENT') ||
    upperRole === 'ROLE_OVCSAS' || upperRole.includes('OVCSAS') || upperRole.includes('VICE CHANCELLOR')
  )) {
    return false;
  }

  if (notif.userId && notif.userId === user.id) {
    return true;
  }

  const targetRole = (notif.targetRole || '').trim().toUpperCase();
  const targetOrg = (notif.targetOrgId || '').trim().toUpperCase();
  const userOrg = (user.orgId || '').trim().toUpperCase();
  const userCollege = (user.collegeId || '').trim().toUpperCase();

  if (upperRole === 'ROLE_ADVISER' || upperRole.includes('ADVISER')) {
    if (targetRole !== 'ROLE_ADVISER' && targetRole !== 'ADVISER') return false;
    if (!targetOrg) return true;
    if (userOrg && userOrg !== 'ADMIN' && userOrg !== 'COLLEGE' && targetOrg === userOrg) return true;
    if (userCollege && orgBelongsToCollege(targetOrg, userCollege)) return true;
    return !userOrg && !userCollege;
  }

  if (upperRole === 'ROLE_DEAN' || upperRole.includes('DEAN')) {
    if (targetRole !== 'ROLE_DEAN' && targetRole !== 'DEAN' && targetRole !== 'COLLEGE DEAN') return false;
    if (!targetOrg) return true;
    if (userCollege && orgBelongsToCollege(targetOrg, userCollege)) return true;
    if (userOrg && userOrg !== 'ADMIN' && userOrg !== 'COLLEGE' && targetOrg === userOrg) return true;
    return false;
  }

  if (upperRole === 'ROLE_OSD' || upperRole.includes('OSD') || upperRole.includes('STUDENT DEVELOPMENT')) {
    return targetRole === 'ROLE_OSD' || targetRole === 'OSD' || targetRole === 'ROLE_OSAS';
  }

  if (upperRole === 'ROLE_OVCSAS' || upperRole.includes('OVCSAS') || upperRole.includes('VICE CHANCELLOR')) {
    return targetRole === 'ROLE_OVCSAS' || targetRole === 'OVCSAS';
  }

  // Student Organization Officer / Member
  if (userOrg && targetOrg === userOrg) {
    return !targetRole || targetRole === 'ROLE_ORGANIZATION' || targetRole === 'ORGANIZATION';
  }

  return false;
}

/**
 * GET /api/notifications
 * Returns notifications authorized for the authenticated user from PostgreSQL.
 */
notificationController.get('/', async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;
  const user = req.authUser;
  if (!user) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }

  try {
    const all = await notificationRepository.listRecent(250);
    const visible = all
      .filter((n) => isNotificationVisibleToUser(n, user))
      .map(({ readByUsers, ...rest }) => ({
        ...rest,
        isRead: Boolean(rest.isRead || readByUsers.includes(user.id))
      }));

    return res.status(200).json({
      success: true,
      notifications: visible
    });
  } catch (error: any) {
    console.error('[NotificationController] Fetch error:', error);
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to fetch notifications.'
    });
  }
});

/**
 * POST /api/notifications
 * Persists one or more notifications to PostgreSQL and broadcasts to any live SSE clients.
 */
notificationController.post('/', async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;
  const user = req.authUser;
  if (!user) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }

  try {
    const rawBody = req.body || {};
    const items: CreateNotificationInput[] = Array.isArray(rawBody.notifications)
      ? rawBody.notifications
      : rawBody.notification
        ? [rawBody.notification]
        : rawBody.id && rawBody.title
          ? [rawBody]
          : [];

    if (items.length === 0) {
      return res.status(400).json({ success: false, message: 'No valid notifications provided.' });
    }

    await notificationRepository.createMany(items);

    const skipEmailDispatch = Boolean(rawBody.skipEmailDispatch);
    for (const item of items) {
      broadcastNotification({
        type: (item.type as any) || 'SYSTEM',
        title: item.title,
        message: item.message,
        activityId: item.activityId,
        activityTitle: item.activityTitle,
        actorName: item.actorName || user.name,
        actorRole: item.actorRole || user.activeRole || user.role,
        targetOrgId: item.targetOrgId,
        targetUserId: item.userId,
        timestamp: item.timestamp || new Date().toISOString(),
        emailId: item.emailId,
        gmailComposeUrl: item.gmailComposeUrl
      });

      if (!skipEmailDispatch) {
        void dispatchEmailsForNotificationItem(item, {
          name: user.name,
          role: user.activeRole || user.role
        });
      }
    }

    return res.status(201).json({
      success: true,
      savedCount: items.length
    });
  } catch (error: any) {
    console.error('[NotificationController] Create error:', error);
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to save notifications.'
    });
  }
});

/**
 * PATCH /api/notifications/:id/read
 * Marks a notification as read for the authenticated user.
 */
notificationController.patch('/:id/read', async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;
  const user = req.authUser;
  if (!user) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }

  try {
    await notificationRepository.markRead(req.params.id, user.id);
    return res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('[NotificationController] Mark read error:', error);
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to mark notification as read.'
    });
  }
});

/**
 * POST /api/notifications/read-all
 * Marks all visible notifications as read for the authenticated user.
 */
notificationController.post('/read-all', async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;
  const user = req.authUser;
  if (!user) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }

  try {
    const all = await notificationRepository.listRecent(250);
    const visibleIds = all
      .filter((n) => isNotificationVisibleToUser(n, user))
      .map((n) => n.id);
    await notificationRepository.markAllRead(visibleIds, user.id);
    return res.status(200).json({ success: true, markedCount: visibleIds.length });
  } catch (error: any) {
    console.error('[NotificationController] Mark all read error:', error);
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to mark all notifications as read.'
    });
  }
});

/**
 * DELETE /api/notifications/:id
 * Deletes a notification by ID if visible to the authenticated user (or Admin).
 */
notificationController.delete('/:id', async (req: AuthenticatedRequest, res: Response) => {
  if (rejectImpersonationAttempt(req, res)) return;
  const user = req.authUser;
  if (!user) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }

  try {
    const all = await notificationRepository.listRecent(250);
    const target = all.find((n) => n.id === req.params.id);
    if (!target) {
      return res.status(404).json({ success: false, message: 'Notification not found.' });
    }
    if (!isNotificationVisibleToUser(target, user)) {
      return res.status(403).json({ success: false, message: 'Forbidden: Notification belongs to another user.' });
    }
    const callerRole = getActiveSessionRole(user);
    const isPersonal = Boolean(target.userId && target.userId === user.id);
    if (isAdminRole(callerRole) || isPersonal) {
      await notificationRepository.deleteById(req.params.id);
    } else {
      // Shared role/org notification: mark read for this user rather than hard-deleting for other recipients
      await notificationRepository.markRead(req.params.id, user.id);
    }
    return res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('[NotificationController] Delete error:', error);
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to delete notification.'
    });
  }
});
