import type { Database } from '@plimail/core';
import type { Generated, Kysely } from 'kysely';
import { sql } from 'kysely';

export type MobilePlatform = 'android' | 'ios';

/** `push_devices` (apps/api migration 0021_push_devices): one row per native app install of a user. */
export type PushDevicesTable = {
  id: Generated<string>;
  user_id: string;
  platform: MobilePlatform;
  /** The relay endpoint the app got from the relay's `POST /register`: a capability, never logged or listed. */
  endpoint: string;
  p256dh: string;
  auth: string;
  /** The long-lived device token the app signs in with, when it sent one: revoking it drops this row. */
  device_token_id: string | null;
  app_version: string;
  locale: string;
  /** Whether the push may carry the sender and subject. Off by default: the app fetches the message. */
  previews: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  last_push_at: Date | null;
};

type DevicesDb = Kysely<{
  push_devices: PushDevicesTable;
  push_subscriptions: { user_id: string; endpoint: string };
}>;

/** What a send needs. */
export type PushDeviceTarget = {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  previews: boolean;
};

/** What the device list shows: no endpoint and no keys (capabilities). */
export type PushDeviceInfo = {
  id: string;
  platform: MobilePlatform;
  deviceTokenId: string | null;
  appVersion: string;
  locale: string;
  previews: boolean;
  createdAt: string;
  updatedAt: string;
  lastPushAt: string | null;
};

export type PushDeviceInput = {
  platform: MobilePlatform;
  endpoint: string;
  p256dh: string;
  auth: string;
  deviceTokenId: string | null;
  appVersion: string;
  locale: string;
  previews: boolean;
};

/** Native app installs per user; one more is refused (409) until the user removes one. */
export const MAX_PUSH_DEVICES = 20;

const iso = (d: Date | string) => (d instanceof Date ? d : new Date(d)).toISOString();

function info(row: {
  id: string;
  platform: MobilePlatform;
  device_token_id: string | null;
  app_version: string;
  locale: string;
  previews: boolean;
  created_at: Date;
  updated_at: Date;
  last_push_at: Date | null;
}): PushDeviceInfo {
  return {
    id: row.id,
    platform: row.platform,
    deviceTokenId: row.device_token_id,
    appVersion: row.app_version,
    locale: row.locale,
    previews: row.previews,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    lastPushAt: row.last_push_at ? iso(row.last_push_at) : null,
  };
}

const INFO_COLUMNS = [
  'id',
  'platform',
  'device_token_id',
  'app_version',
  'locale',
  'previews',
  'created_at',
  'updated_at',
  'last_push_at',
] as const;

/** The database side of native app push, on `push_devices`. Every method is scoped by user except the send-side ones. */
export class PushDeviceStore {
  private readonly db: DevicesDb;

  constructor(db: Database) {
    this.db = db as unknown as DevicesDb;
  }

  /**
   * Registers or refreshes an install, keyed by (user, endpoint): the app registering again (new app
   * version, locale, keys or preview choice) updates its row. A browser subscription of the user on the
   * same endpoint is removed, so the device never gets the same mail twice. Null when the user already
   * has MAX_PUSH_DEVICES other installs.
   */
  async upsert(userId: string, input: PushDeviceInput): Promise<PushDeviceInfo | null> {
    return this.db.transaction().execute(async (trx) => {
      // Serializes the count and the insert per user: two registrations at once cannot pass the cap together.
      await sql`SELECT pg_advisory_xact_lock(hashtext('push_devices'), hashtext(${userId}))`.execute(trx);
      const existing = await trx
        .selectFrom('push_devices')
        .select('id')
        .where('user_id', '=', userId)
        .where('endpoint', '=', input.endpoint)
        .executeTakeFirst();
      if (!existing) {
        const { n } = await trx
          .selectFrom('push_devices')
          .select((eb) => eb.fn.countAll<string>().as('n'))
          .where('user_id', '=', userId)
          .executeTakeFirstOrThrow();
        if (Number(n) >= MAX_PUSH_DEVICES) return null;
      }
      const values = {
        platform: input.platform,
        p256dh: input.p256dh,
        auth: input.auth,
        device_token_id: input.deviceTokenId,
        app_version: input.appVersion,
        locale: input.locale,
        previews: input.previews,
      };
      const row = await trx
        .insertInto('push_devices')
        .values({ user_id: userId, endpoint: input.endpoint, ...values })
        .onConflict((oc) =>
          oc.columns(['user_id', 'endpoint']).doUpdateSet({ ...values, updated_at: sql`NOW()` }),
        )
        .returning(INFO_COLUMNS)
        .executeTakeFirstOrThrow();
      await trx
        .deleteFrom('push_subscriptions')
        .where('user_id', '=', userId)
        .where('endpoint', '=', input.endpoint)
        .execute();
      return info(row);
    });
  }

  async list(userId: string): Promise<PushDeviceInfo[]> {
    const rows = await this.db
      .selectFrom('push_devices')
      .select(INFO_COLUMNS)
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
    return rows.map(info);
  }

  /** False when the user has no such install. */
  async remove(userId: string, id: string): Promise<boolean> {
    const res = await this.db
      .deleteFrom('push_devices')
      .where('user_id', '=', userId)
      .where('id', '=', id)
      .executeTakeFirst();
    return Number(res.numDeletedRows) > 0;
  }

  /**
   * Called when a device token is revoked (or expires): the install it signed in with stops getting
   * pushes at once. Returns how many rows went.
   */
  async removeForDeviceToken(userId: string, deviceTokenId: string): Promise<number> {
    const res = await this.db
      .deleteFrom('push_devices')
      .where('user_id', '=', userId)
      .where('device_token_id', '=', deviceTokenId)
      .executeTakeFirst();
    return Number(res.numDeletedRows);
  }

  /** The send side: every install of the user, with its endpoint and keys. */
  async targets(userId: string): Promise<PushDeviceTarget[]> {
    return this.db
      .selectFrom('push_devices')
      .select(['id', 'endpoint', 'p256dh', 'auth', 'previews'])
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .orderBy('id')
      .execute();
  }

  /** Installs the relay said are gone (404/410): the app was uninstalled or its token was renewed. */
  async removeIds(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db.deleteFrom('push_devices').where('id', 'in', ids).execute();
  }

  async touch(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.db
      .updateTable('push_devices')
      .set({ last_push_at: sql`NOW()` })
      .where('id', 'in', ids)
      .execute();
  }
}
