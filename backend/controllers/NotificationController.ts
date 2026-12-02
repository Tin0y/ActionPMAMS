import { Router, Response } from 'express';
import { emailService, EmailDispatchOptions } from '../services/EmailService';
import { query, sqlText } from '../database';
import {
  AuthenticatedRequest,
  requireAdmin,
  requireAuth
} from '../services/AuthService';
import { rejectImpersonationAttempt } from '../services/AuthorizationService';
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

/**
 * POST /api/notifications/send-email
 * Dispatches an external notification via Gmail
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

    // Resolve live recipient emails from PostgreSQL when targetOrgId / targetRole is provided
    const recipients: Array<{ email: string; name: string }> = [];
    const seenEmails = new Set<string>();

    if (payload.targetOrgId || payload.targetRole) {
      const conditions: string[] = ['COALESCE(is_active, true) = true', "COALESCE(email, '') <> ''"];
      if (payload.targetOrgId && payload.targetOrgId.trim()) {
        conditions.push(`UPPER(COALESCE(org_id_code, '')) = UPPER(${sqlText(payload.targetOrgId.trim())})`);
      }
      if (payload.targetRole && payload.targetRole.trim()) {
        const cleanRole = payload.targetRole.trim().toUpperCase();
        conditions.push(`(UPPER(COALESCE(role_code, '')) = ${sqlText(cleanRole)} OR UPPER(COALESCE(roles::text, '')) LIKE ${sqlText(`%${cleanRole}%`)})`);
      }
      try {
        const dbUsers = await query<{ email: string; full_name: string }>(
          `SELECT email, TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')) AS full_name FROM apmams.users WHERE ${conditions.join(' AND ')} LIMIT 10`
        );
        for (const u of dbUsers) {
          const email = (u.email || '').trim();
          const key = email.toLowerCase();
          if (email && !seenEmails.has(key)) {
            seenEmails.add(key);
            recipients.push({ email, name: u.full_name || payload.toName || 'MSUN User' });
          }
        }
      } catch (dbErr) {
        console.warn('[NotificationController] DB recipient lookup fallback:', dbErr);
      }
    }

    if (recipients.length === 0 && payload.toEmail) {
      recipients.push({ email: payload.toEmail, name: payload.toName || 'MSUN User' });
    }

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
      emailResult = await emailService.sendEmailNotification(email);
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
    if (target && !isNotificationVisibleToUser(target, user)) {
      return res.status(403).json({ success: false, message: 'Forbidden: Notification belongs to another user.' });
    }
    await notificationRepository.deleteById(req.params.id);
    return res.status(200).json({ success: true });
  } catch (error: any) {
    console.error('[NotificationController] Delete error:', error);
    return res.status(500).json({
      success: false,
      message: error?.message || 'Failed to delete notification.'
    });
  }
});
