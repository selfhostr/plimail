import { createHash } from 'node:crypto';
import type { Database } from '@plimail/core';
import type { Generated, Kysely, RawBuilder } from 'kysely';
import { sql } from 'kysely';
import { type PushRelay, relayEndpoint } from './relay.ts';

export type MobilePlatform = 'android' | 'ios';

/** `push_devices` (apps/api migration 0054_push_installs): one row per native app install of a user. */
export type PushDevicesTable = {
  id: Generated<string>;
  user_id: string;
  platform: MobilePlatform;
  /** The relay endpoint the app got from the relay's `POST /register`: a capability, never logged or listed. */
  endpoint: string;
  p256dh: string;
  auth: string;
  /**
   * The device token (`device_tokens`, bearer sign-in) the request that registered this install was
   * authenticated with. The install pushes only while that token is valid.
   */
  device_token_id: string | null;
  /**
   * SHA-256 (hex) of the cookie session that registered it, when no device token did. The install pushes
   * only while that session exists, and `auth.logout` of that session deletes it.
   */
  session_hash: string | null;
  app_version: string;
  locale: string;
  /** Whether the push may carry the sender and subject. Off by default: the app fetches the message. */
  previews: Generated<boolean>;
  /**
   * The install's X-Wing public key (base64url), for the post-quantum layer (xwing.ts). A column added by a
   * later migration: until it runs the store neither writes nor reads it (`supportsXWing`).
   */
  xwing_key?: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  last_push_at: Date | null;
};

/** `push_device_features` (apps/api migration 0075): what each install said it can show beyond new mail. */
export type PushDeviceFeaturesTable = { device_id: string; feature: string };

type DevicesDb = Kysely<{
  push_devices: PushDevicesTable;
  push_device_features: PushDeviceFeaturesTable;
  push_subscriptions: { user_id: string; endpoint: string };
}>;

/** How long a device token stays valid without use: DEVICE_IDLE_MS of apps/api auth/deviceTokens.ts. */
export const DEVICE_TOKEN_IDLE_DAYS = 90;

/** The `session_hash` of a session id. */
export const sessionHash = (sessionId: string): string =>
  createHash('sha256').update(sessionId).digest('hex');

/** The sign-in a push registration belongs to: the device token of the request, else its cookie session. */
export type PushSignIn = { deviceTokenId: string } | { sessionId: string };

const currentEpoch = (userId: RawBuilder<unknown>) =>
  sql<number>`COALESCE((SELECT e.epoch FROM user_session_epochs e WHERE e.user_id = ${userId}), 0)`;

/** SQL: the device token `tokenId` (text) still signs `userId` in. */
export const tokenSignInValid = (userId: RawBuilder<unknown>, tokenId: RawBuilder<unknown>) =>
  sql<boolean>`EXISTS (SELECT 1 FROM device_tokens t WHERE t.id::text = ${tokenId}
    AND t.user_id = ${userId} AND t.revoked_at IS NULL
    AND COALESCE(t.last_used_at, t.created_at) > NOW() - make_interval(days => ${DEVICE_TOKEN_IDLE_DAYS})
    AND t.epoch = ${currentEpoch(userId)})`;

/** SQL: `userId` has an unexpired cookie session whose id hashes to `hash`, whatever its epoch. */
export const sessionExists = (userId: RawBuilder<unknown>, hash: RawBuilder<unknown>) =>
  sql<boolean>`EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = ${userId}
    AND encode(sha256(convert_to(s.id, 'UTF8')), 'hex') = ${hash}
    AND s.expires_at > NOW())`;

/** SQL: that session exists and is on the user's current epoch: it still signs in. */
export const sessionSignInValid = (userId: RawBuilder<unknown>, hash: RawBuilder<unknown>) =>
  sql<boolean>`EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = ${userId}
    AND encode(sha256(convert_to(s.id, 'UTF8')), 'hex') = ${hash}
    AND s.expires_at > NOW()
    AND COALESCE((s.data->>'sessionEpoch')::int, 0) >= ${currentEpoch(userId)})`;

/** What a send needs. */
export type PushDeviceTarget = {
  id: string;
  /** Which app: a silent push goes to iOS only (Android has no use for it). */
  platform?: MobilePlatform;
  endpoint: string;
  p256dh: string;
  auth: string;
  previews: boolean;
  /** The language the install registered with. */
  locale?: string;
  /**
   * The install's X-Wing public key (base64url, 1216 bytes), when it registered one: its pushes get the
   * post-quantum layer (xwing.ts).
   */
  xwing?: string | null;
  /** What the install said it can show beyond new mail (`calendar_reminder`); empty before migration 0075. */
  features?: string[];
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
  /** The same endpoint under the relay's former names: a row left there is this phone's, and goes. */
  formerEndpoints?: readonly string[];
  p256dh: string;
  auth: string;
  /** The authentication of the registering request: its device token, else its cookie session. */
  signIn: PushSignIn;
  appVersion: string;
  locale: string;
  previews: boolean;
  /** The X-Wing public key (base64url, 1216 bytes); null or absent: RFC 8291 only. */
  xwing?: string | null;
  /** The pushes the install can show beyond new mail; replaces the previous list, absent: none. */
  features?: readonly string[];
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
   * Registers or refreshes an install. The endpoint is unique across users: whoever registers it last owns
   * it, and any row of another user on it (and any browser subscription on it, whoever's) is deleted in the
   * same transaction. The relay answers the same endpoint for the same phone and instance, so a phone
   * handed over, or an app signed out and into another account, must stop getting the previous user's mail.
   * Null when the user already has MAX_PUSH_DEVICES other installs.
   */
  async upsert(userId: string, input: PushDeviceInput): Promise<PushDeviceInfo | null> {
    // Asked before the transaction: on a single connection (PGlite) a query beside it would wait for it.
    // A registration without a key clears the previous one: the app no longer has it, or never had it.
    const xwing = (await this.supportsXWing()) ? { xwing_key: input.xwing ?? null } : {};
    const features = (await this.supportsFeatures()) ? [...new Set(input.features ?? [])] : null;
    const former = input.formerEndpoints ?? [];
    const names = [input.endpoint, ...former];
    return this.db.transaction().execute(async (trx) => {
      // Serializes the count and the insert per user: two registrations at once cannot pass the cap together.
      await sql`SELECT pg_advisory_xact_lock(hashtext('push_devices'), hashtext(${userId}))`.execute(trx);
      const { n } = await trx
        .selectFrom('push_devices')
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .where('user_id', '=', userId)
        .where('endpoint', 'not in', names)
        .executeTakeFirstOrThrow();
      if (Number(n) >= MAX_PUSH_DEVICES) return null;
      await trx
        .deleteFrom('push_devices')
        .where('endpoint', '=', input.endpoint)
        .where('user_id', '<>', userId)
        .execute();
      if (former.length > 0) await trx.deleteFrom('push_devices').where('endpoint', 'in', former).execute();
      await trx.deleteFrom('push_subscriptions').where('endpoint', 'in', names).execute();
      const values = {
        user_id: userId,
        platform: input.platform,
        p256dh: input.p256dh,
        auth: input.auth,
        device_token_id: 'deviceTokenId' in input.signIn ? input.signIn.deviceTokenId : null,
        session_hash: 'sessionId' in input.signIn ? sessionHash(input.signIn.sessionId) : null,
        app_version: input.appVersion,
        locale: input.locale,
        previews: input.previews,
        ...xwing,
      };
      // ON CONFLICT also takes the row over when another user's registration of the same endpoint raced ours.
      const row = await trx
        .insertInto('push_devices')
        .values({ endpoint: input.endpoint, ...values })
        .onConflict((oc) => oc.column('endpoint').doUpdateSet({ ...values, updated_at: sql`NOW()` }))
        .returning(INFO_COLUMNS)
        .executeTakeFirstOrThrow();
      // Each registration says it all: an app downgraded to a version that cannot show a reminder stops getting them.
      if (features) {
        await trx.deleteFrom('push_device_features').where('device_id', '=', row.id).execute();
        if (features.length > 0)
          await trx
            .insertInto('push_device_features')
            .values(features.map((feature) => ({ device_id: row.id, feature })))
            .execute();
      }
      return info(row);
    });
  }

  /**
   * At start, after the relay changed its name: the endpoints under a former name (`previousOrigins`) are put under
   * the present one, path unchanged, or the phones that never register again would be lost. When that endpoint has a
   * row already it is the same phone: the one registered last stays, the other goes. Safe to run again, and undone by
   * running it with the two names the other way round.
   */
  async moveToRelay(relay: Omit<PushRelay, 'token'>): Promise<{ moved: number; replaced: number }> {
    if (!relay.previousOrigins?.length) return { moved: 0, replaced: 0 };
    return this.db.transaction().execute(async (trx) => {
      // No registration between the reading and the writing; a start never waits long for it.
      await sql`SET LOCAL lock_timeout = '10s'`.execute(trx);
      await sql`LOCK TABLE push_devices IN SHARE ROW EXCLUSIVE MODE`.execute(trx);
      const rows = await trx
        .selectFrom('push_devices')
        .select(['id', 'endpoint'])
        .orderBy('updated_at', 'desc')
        .orderBy('created_at', 'desc')
        .orderBy('id')
        .execute();
      const taken = new Set<string>();
      const replaced: string[] = [];
      const moved: { id: string; endpoint: string }[] = [];
      for (const { id, endpoint } of rows) {
        const target = relayEndpoint(relay, endpoint);
        if (!target) continue;
        if (taken.has(target)) replaced.push(id);
        else if (target !== endpoint) moved.push({ id, endpoint: target });
        taken.add(target);
      }
      if (replaced.length > 0)
        await sql`DELETE FROM push_devices WHERE id = ANY(${replaced}::uuid[])`.execute(trx);
      if (moved.length > 0)
        await sql`UPDATE push_devices d SET endpoint = m.endpoint
          FROM unnest(${moved.map((m) => m.id)}::uuid[], ${moved.map((m) => m.endpoint)}::text[]) AS m(id, endpoint)
          WHERE d.id = m.id`.execute(trx);
      return { moved: moved.length, replaced: replaced.length };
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

  /** `auth.logout` of a cookie session: the installs it registered stop at once. */
  async removeForSession(userId: string, sessionId: string): Promise<number> {
    const res = await this.db
      .deleteFrom('push_devices')
      .where('user_id', '=', userId)
      .where('session_hash', '=', sessionHash(sessionId))
      .executeTakeFirst();
    return Number(res.numDeletedRows);
  }

  /** Whether the user has any install: lets the notifier skip its queries for users without one. */
  async any(userId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('push_devices')
      .select('id')
      .where('user_id', '=', userId)
      .limit(1)
      .executeTakeFirst();
    return !!row;
  }

  /**
   * The send side: the installs of the user whose sign-in is still valid, with endpoint and keys. An
   * install registered with a device token needs that token not revoked, used in the last
   * DEVICE_TOKEN_IDLE_DAYS and on the user's current session epoch (a password change ends it); one
   * registered with a cookie session needs that session unexpired and on the current epoch. The others are
   * deleted here: their sign-in can never come back. Without the `device_tokens` table (not migrated yet),
   * no install can have a device token, and one that says it has is not valid.
   */
  async targets(userId: string): Promise<PushDeviceTarget[]> {
    const tokens = await this.hasDeviceTokens();
    const owner = sql`d.user_id`;
    const tokenValid = tokens ? tokenSignInValid(owner, sql`d.device_token_id`) : sql<boolean>`false`;
    const sessionValid = sessionSignInValid(owner, sql`d.session_hash`);
    const xwing = (await this.supportsXWing()) ? sql`d.xwing_key` : sql`NULL`;
    const features = (await this.supportsFeatures())
      ? sql`COALESCE((SELECT array_agg(f.feature ORDER BY f.feature) FROM push_device_features f
          WHERE f.device_id = d.id), '{}'::text[])`
      : sql`'{}'::text[]`;
    const { rows } = await sql<PushDeviceTarget & { valid: boolean }>`
      SELECT d.id, d.platform, d.endpoint, d.p256dh, d.auth, d.previews, d.locale, ${xwing} AS xwing,
        ${features} AS features,
        CASE WHEN d.device_token_id IS NOT NULL THEN ${tokenValid}
             WHEN d.session_hash IS NOT NULL THEN ${sessionValid}
             ELSE false END AS valid
      FROM push_devices d WHERE d.user_id = ${userId}
      ORDER BY d.created_at, d.id`.execute(this.db);
    const dead = rows.filter((r) => !r.valid).map((r) => r.id);
    if (dead.length > 0) await this.removeIds(dead);
    return rows.filter((r) => r.valid).map(({ valid: _valid, ...t }) => t);
  }

  private deviceTokensSeen = false;

  /** Once the table exists it stays: only the absence is asked again. */
  private async hasDeviceTokens(): Promise<boolean> {
    if (this.deviceTokensSeen) return true;
    const { rows } = await sql<{ t: string | null }>`SELECT to_regclass('device_tokens')::text AS t`.execute(
      this.db,
    );
    this.deviceTokensSeen = !!rows[0]?.t;
    return this.deviceTokensSeen;
  }

  private featuresSeen = false;

  /** Whether `push_device_features` exists (migration 0075 has run). Once it exists it stays. */
  async supportsFeatures(): Promise<boolean> {
    if (this.featuresSeen) return true;
    const { rows } = await sql<{
      t: string | null;
    }>`SELECT to_regclass('push_device_features')::text AS t`.execute(this.db);
    this.featuresSeen = !!rows[0]?.t;
    return this.featuresSeen;
  }

  private xwingSeen = false;

  /**
   * Whether `push_devices` has its `xwing_key` column (its migration has run): without it the X-Wing key of
   * a registration is not kept and every push is RFC 8291 only. Once the column exists it stays.
   */
  async supportsXWing(): Promise<boolean> {
    if (this.xwingSeen) return true;
    const { rows } = await sql<{ n: number }>`SELECT 1 AS n FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'push_devices' AND column_name = 'xwing_key'`.execute(
      this.db,
    );
    this.xwingSeen = rows.length > 0;
    return this.xwingSeen;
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
