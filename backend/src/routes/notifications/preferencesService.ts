import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';

export const notificationPreferencesSchema = z
  .object({
    emailReminders: z.boolean().optional(),
    timezone: z.string().trim().min(1).max(100).optional(),
  })
  .strict()
  .refine(
    (value) => value.emailReminders !== undefined || value.timezone !== undefined,
    { message: 'At least one preference must be provided.' },
  );

export type NotificationPreferencesInput = z.infer<typeof notificationPreferencesSchema>;

export interface NotificationPreferences {
  address: string;
  emailReminders: boolean;
  timezone: string;
  unsubscribedAt: string | null;
  updatedAt: string;
  mandatoryInAppSettlementNotifications: true;
  unsubscribeToken?: string;
}

export interface NotificationPreferencesRepository {
  get(address: string): Promise<NotificationPreferences | null>;
  save(
    address: string,
    input: NotificationPreferencesInput,
    unsubscribeTokenHash: string | null,
  ): Promise<NotificationPreferences>;
  unsubscribe(hash: string): Promise<boolean>;
}

export class PostgresNotificationPreferencesRepository implements NotificationPreferencesRepository {
  constructor(private readonly pool: Pool) {}

  async get(address: string) {
    const result = await this.pool.query(
      'SELECT address, email_reminders_enabled, timezone, unsubscribed_at, updated_at FROM user_notification_preferences WHERE address = $1',
      [address],
    );
    return result.rows[0] ? this.map(result.rows[0]) : null;
  }

  async save(
    address: string,
    input: NotificationPreferencesInput,
    unsubscribeTokenHash: string | null,
  ) {
    const result = await this.pool.query(
      `INSERT INTO user_notification_preferences (
         address, email_reminders_enabled, timezone, unsubscribe_token_hash, unsubscribed_at
       )
       VALUES ($1, COALESCE($2, FALSE), COALESCE($3, 'UTC'), $4,
         CASE WHEN $2 = FALSE THEN NOW() ELSE NULL END)
       ON CONFLICT (address) DO UPDATE SET
         email_reminders_enabled = COALESCE($2, user_notification_preferences.email_reminders_enabled),
         timezone = COALESCE($3, user_notification_preferences.timezone),
         unsubscribe_token_hash = CASE
           WHEN $2 = TRUE THEN $4
           WHEN $2 = FALSE THEN NULL
           ELSE user_notification_preferences.unsubscribe_token_hash
         END,
         unsubscribed_at = CASE
           WHEN $2 = TRUE THEN NULL
           WHEN $2 = FALSE THEN NOW()
           ELSE user_notification_preferences.unsubscribed_at
         END,
         updated_at = NOW()
       RETURNING address, email_reminders_enabled, timezone, unsubscribed_at, updated_at`,
      [address, input.emailReminders ?? null, input.timezone ?? null, unsubscribeTokenHash],
    );
    return this.map(result.rows[0]);
  }

  async unsubscribe(hash: string) {
    const result = await this.pool.query(
      'UPDATE user_notification_preferences SET email_reminders_enabled = FALSE, unsubscribe_token_hash = NULL, unsubscribed_at = NOW(), updated_at = NOW() WHERE unsubscribe_token_hash = $1 AND email_reminders_enabled = TRUE',
      [hash],
    );
    return (result.rowCount ?? 0) > 0;
  }

  private map(row: Record<string, any>): NotificationPreferences {
    return {
      address: row.address,
      emailReminders: row.email_reminders_enabled,
      timezone: row.timezone,
      unsubscribedAt: row.unsubscribed_at ? new Date(row.unsubscribed_at).toISOString() : null,
      updatedAt: new Date(row.updated_at).toISOString(),
      mandatoryInAppSettlementNotifications: true,
    };
  }
}

export class NotificationPreferencesService {
  constructor(private readonly repo: NotificationPreferencesRepository) {}

  async get(address: string): Promise<NotificationPreferences> {
    return (
      (await this.repo.get(address)) ?? {
        address,
        emailReminders: false,
        timezone: 'UTC',
        unsubscribedAt: null,
        updatedAt: new Date(0).toISOString(),
        mandatoryInAppSettlementNotifications: true,
      }
    );
  }

  async update(address: string, input: unknown) {
    const parsed = notificationPreferencesSchema.safeParse(input);
    if (!parsed.success) {
      throw Object.assign(new Error('Invalid notification preferences'), {
        statusCode: 400,
        code: 'BAD_REQUEST',
        details: parsed.error.issues,
      });
    }

    if (parsed.data.timezone !== undefined) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: parsed.data.timezone });
      } catch {
        throw Object.assign(new Error('timezone must be a valid IANA timezone'), {
          statusCode: 400,
          code: 'INVALID_TIMEZONE',
        });
      }
    }

    // Only an explicit opt-in issues a fresh token. Timezone-only updates must
    // preserve the existing unsubscribe link, while opting out revokes it.
    const token =
      parsed.data.emailReminders === true ? randomBytes(32).toString('base64url') : null;
    const tokenHash = token
      ? createHash('sha256').update(token).digest('hex')
      : null;
    const saved = await this.repo.save(address, parsed.data, tokenHash);

    return token ? { ...saved, unsubscribeToken: token } : saved;
  }

  async unsubscribe(token: string) {
    if (!token || token.length > 256) return false;
    const hash = createHash('sha256').update(token).digest('hex');
    return this.repo.unsubscribe(hash);
  }
}
