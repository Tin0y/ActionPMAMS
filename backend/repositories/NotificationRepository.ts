import { executeRawSql, query, sqlEscape, sqlText } from '../database';

export interface NotificationRow {
  id: string;
  targetOrgId: string;
  targetRole: string | null;
  userId: string | null;
  activityId: string | null;
  activityTitle: string | null;
  type: 'APPROVAL' | 'SUBMISSION' | 'DEFERRAL' | 'SYSTEM' | 'EMAIL';
  title: string;
  message: string;
  actorName: string | null;
  actorRole: string | null;
  stageName: string | null;
  timestamp: string;
  isRead: boolean;
  readByUsers: string[];
  emailId: string | null;
  gmailComposeUrl: string | null;
  deliveryStatus: 'DELIVERED' | 'SENT' | 'SIMULATED' | null;
}

export interface CreateNotificationInput {
  id: string;
  targetOrgId?: string;
  targetRole?: string;
  userId?: string;
  activityId?: string;
  activityTitle?: string;
  type?: string;
  title: string;
  message: string;
  actorName?: string;
  actorRole?: string;
  stageName?: string;
  timestamp?: string;
  isRead?: boolean;
  emailId?: string;
  gmailComposeUrl?: string;
  deliveryStatus?: string;
}

const VALID_TYPES = new Set(['APPROVAL', 'SUBMISSION', 'DEFERRAL', 'SYSTEM', 'EMAIL']);
const VALID_DELIVERY = new Set(['DELIVERED', 'SENT', 'SIMULATED']);

export class NotificationRepository {
  /**
   * Lists the most recent notifications stored in PostgreSQL.
   */
  async listRecent(limit = 200): Promise<NotificationRow[]> {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const sql = `
      SELECT
        notification_id AS "id",
        target_org_id AS "targetOrgId",
        target_role AS "targetRole",
        user_id AS "userId",
        activity_id AS "activityId",
        activity_title AS "activityTitle",
        type AS "type",
        title AS "title",
        message AS "message",
        actor_name AS "actorName",
        actor_role AS "actorRole",
        stage_name AS "stageName",
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "timestamp",
        is_read AS "isRead",
        COALESCE(read_by_users, '[]'::jsonb) AS "readByUsers",
        email_id AS "emailId",
        gmail_compose_url AS "gmailComposeUrl",
        delivery_status AS "deliveryStatus"
      FROM apmams.notifications
      ORDER BY created_at DESC
      LIMIT ${safeLimit}
    `;
    const rows = await query<any>(sql);
    return rows.map((row) => ({
      id: String(row.id),
      targetOrgId: String(row.targetOrgId || ''),
      targetRole: row.targetRole || null,
      userId: row.userId || null,
      activityId: row.activityId || null,
      activityTitle: row.activityTitle || null,
      type: VALID_TYPES.has(row.type) ? row.type : 'SYSTEM',
      title: String(row.title || ''),
      message: String(row.message || ''),
      actorName: row.actorName || null,
      actorRole: row.actorRole || null,
      stageName: row.stageName || null,
      timestamp: row.timestamp || new Date().toISOString(),
      isRead: Boolean(row.isRead),
      readByUsers: Array.isArray(row.readByUsers) ? row.readByUsers.map(String) : [],
      emailId: row.emailId || null,
      gmailComposeUrl: row.gmailComposeUrl || null,
      deliveryStatus: VALID_DELIVERY.has(row.deliveryStatus) ? row.deliveryStatus : null
    }));
  }

  /**
   * Persists one or more notifications into PostgreSQL (idempotent by notification_id).
   */
  async createMany(items: CreateNotificationInput[]): Promise<void> {
    if (!Array.isArray(items) || items.length === 0) return;

    const values = items
      .filter((item) => item && item.id && item.title && item.message)
      .map((item) => {
        const type = VALID_TYPES.has(String(item.type || '').toUpperCase())
          ? String(item.type).toUpperCase()
          : 'SYSTEM';
        const deliveryStatus = VALID_DELIVERY.has(String(item.deliveryStatus || '').toUpperCase())
          ? String(item.deliveryStatus).toUpperCase()
          : null;
        const createdAt = item.timestamp && !Number.isNaN(Date.parse(item.timestamp))
          ? `${sqlText(new Date(item.timestamp).toISOString())}::timestamptz`
          : 'CURRENT_TIMESTAMP';

        return `(
          ${sqlText(String(item.id).slice(0, 128))},
          ${sqlText(String(item.targetOrgId || '').slice(0, 128))},
          ${item.targetRole ? sqlText(String(item.targetRole).slice(0, 64)) : 'NULL'},
          ${item.userId ? sqlText(String(item.userId).slice(0, 128)) : 'NULL'},
          ${item.activityId ? sqlText(String(item.activityId).slice(0, 128)) : 'NULL'},
          ${item.activityTitle ? sqlText(String(item.activityTitle)) : 'NULL'},
          ${sqlText(type)},
          ${sqlText(String(item.title))},
          ${sqlText(String(item.message))},
          ${item.actorName ? sqlText(String(item.actorName)) : 'NULL'},
          ${item.actorRole ? sqlText(String(item.actorRole).slice(0, 64)) : 'NULL'},
          ${item.stageName ? sqlText(String(item.stageName)) : 'NULL'},
          ${sqlEscape(Boolean(item.isRead))},
          '[]'::jsonb,
          ${item.emailId ? sqlText(String(item.emailId)) : 'NULL'},
          ${item.gmailComposeUrl ? sqlText(String(item.gmailComposeUrl)) : 'NULL'},
          ${deliveryStatus ? sqlText(deliveryStatus) : 'NULL'},
          ${createdAt}
        )`;
      });

    if (values.length === 0) return;

    const sql = `
      INSERT INTO apmams.notifications (
        notification_id,
        target_org_id,
        target_role,
        user_id,
        activity_id,
        activity_title,
        type,
        title,
        message,
        actor_name,
        actor_role,
        stage_name,
        is_read,
        read_by_users,
        email_id,
        gmail_compose_url,
        delivery_status,
        created_at
      )
      VALUES ${values.join(',\n')}
      ON CONFLICT (notification_id) DO NOTHING;
    `;

    await executeRawSql(sql);
  }

  /**
   * Marks a single notification as read for the specified user.
   */
  async markRead(notificationId: string, userId: string): Promise<void> {
    if (!notificationId || !userId) return;
    const userJson = sqlEscape([userId]);
    const sql = `
      UPDATE apmams.notifications
      SET read_by_users = CASE
        WHEN NOT (COALESCE(read_by_users, '[]'::jsonb) @> ${userJson})
          THEN COALESCE(read_by_users, '[]'::jsonb) || ${userJson}
        ELSE COALESCE(read_by_users, '[]'::jsonb)
      END
      WHERE notification_id = ${sqlText(notificationId)};
    `;
    await executeRawSql(sql);
  }

  /**
   * Marks multiple notifications as read for the specified user.
   */
  async markAllRead(notificationIds: string[], userId: string): Promise<void> {
    const cleanIds = (notificationIds || []).filter(Boolean).slice(0, 500);
    if (cleanIds.length === 0 || !userId) return;
    const idList = cleanIds.map((id) => sqlText(id)).join(', ');
    const userJson = sqlEscape([userId]);
    const sql = `
      UPDATE apmams.notifications
      SET read_by_users = CASE
        WHEN NOT (COALESCE(read_by_users, '[]'::jsonb) @> ${userJson})
          THEN COALESCE(read_by_users, '[]'::jsonb) || ${userJson}
        ELSE COALESCE(read_by_users, '[]'::jsonb)
      END
      WHERE notification_id IN (${idList});
    `;
    await executeRawSql(sql);
  }

  /**
   * Deletes a notification by ID.
   */
  async deleteById(notificationId: string): Promise<void> {
    if (!notificationId) return;
    await executeRawSql(
      `DELETE FROM apmams.notifications WHERE notification_id = ${sqlText(notificationId)};`
    );
  }
}

export const notificationRepository = new NotificationRepository();
