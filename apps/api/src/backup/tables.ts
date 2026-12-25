// What a backup holds (specs/api/admin.md#backup-content): every table of the schema is either one of the
// record kinds below, with the columns it carries, or excluded with a reason. A table or a column that is
// neither fails the test in tables.test.ts and makes `admin.backupCheck` answer 500, so a migration that adds
// one has to decide. Ids are kept as they are: a replace restore starts from an emptied instance, and ids
// are referenced from places a remap would miss (preferences, signature HTML, sealed scheduled messages).

import type { Database } from '@plimail/core';
import { aad as scheduledAad } from '@plimail/smtp';
import { sql } from 'kysely';

/** How a secret column is carried. `enc`: `enc:v1` under ENCRYPTION_KEY, decrypted out and re-encrypted in.
 * `plain`: kept as stored (a hash, a key the client already protects). `sealed`: scheduled-send bytes. */
export type SecretCodec = 'enc' | 'plain' | 'sealed';

/** The row is left out of a backup without secrets (it is of no use without the column). */
export const DROP_ROW = Symbol('drop row');

export type ColumnSpec = {
  secret?: SecretCodec;
  /** The value a backup without secrets carries instead (default null), or DROP_ROW. */
  without?: unknown;
  /** Bytes moved to `files/<kind>/<row id>` instead of the line. */
  file?: true;
};

export type Row = Record<string, unknown>;

export type SealedAad = (row: Row, ctx: { versionOf(scheduledId: string): number | undefined }) => string;

export type RecordSpec = {
  table: string;
  /** The record kind in the archive, stable across table renames. */
  kind: string;
  /** The `data/<entity>.jsonl` file the records go to. */
  entity: string;
  v: 1;
  /** Primary key columns: the export order. */
  key: string[];
  columns: Record<string, ColumnSpec | true>;
  /** Columns of the table left out, with the reason. */
  dropped?: Record<string, string>;
  /** SQL condition on the rows that are carried (constants only). */
  where?: string;
  /**
   * The rows whose number tells that a person changed something (SQL condition, constants only); absent: all of
   * them. `NONE`: the server adds or removes rows of this table by itself, and nothing tells them apart. A plan of
   * restore is not refused for those (backup/restore.ts).
   */
  byPeople?: string;
  /** Additional data of the `sealed` columns. */
  aad?: Record<string, SealedAad>;
  /** Changes a row on its way out (`withSecrets` false: the secret columns are already blanked). */
  onExport?: (row: Row, withSecrets: boolean) => void;
};

const AI_REMOVED = 'AI is removed (the V1 plan)';
const CHAT_V1 = 'team chat v1: not part of a backup yet (a restore starts with an empty chat)';
const NONE = 'false';
const SCHEDULED_ACTIVE = `status IN ('scheduled', 'paused', 'editing')`;

/** In insert order: a row only references rows of earlier kinds. */
export const RECORDS: readonly RecordSpec[] = [
  {
    table: 'users',
    kind: 'user',
    entity: 'users',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      username: true,
      password_hash: { secret: 'plain' },
      created_at: true,
      preferences: true,
      is_admin: true,
      totp_secret: { secret: 'enc' },
      totp_enabled: true,
      display_name: true,
      avatar: true,
      // Kept so that a restore gives everyone the colour they had; a backup without it (older) gets the trigger's.
      avatar_color: true,
      recovery_email: true,
      lock_pin_hash: { secret: 'plain' },
      pgp_kdf_salt: true,
    },
    dropped: {
      last_seen_at: 'activity, not setup',
      ai_enabled: AI_REMOVED,
      ai_writing_style: AI_REMOVED,
      ai_writing_style_enabled: AI_REMOVED,
      ai_writing_style_samples: AI_REMOVED,
      ai_writing_style_updated_at: AI_REMOVED,
    },
    // No usable TOTP secret (left out, or not decryptable): two-factor off rather than a locked account.
    onExport: (row) => {
      if (!row.totp_secret) row.totp_enabled = false;
    },
  },
  {
    table: 'oidc_providers',
    kind: 'oidcProvider',
    entity: 'system',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      name: true,
      slug: true,
      issuer_url: true,
      client_id: true,
      client_secret: { secret: 'enc', without: '' },
      scopes: true,
      provisioning_mode: true,
      allowed_domains: true,
      enabled: true,
      require_email_verified: true,
      created_at: true,
      updated_at: true,
      allow_insecure: true,
      admin_group_claim: true,
      admin_group_value: true,
      rp_initiated_logout: true,
      login_match_claim: true,
    },
    onExport: (row, withSecrets) => {
      if (!withSecrets) row.enabled = false;
    },
  },
  {
    table: 'user_identities',
    kind: 'userIdentity',
    entity: 'users',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      provider_id: true,
      issuer: true,
      subject: true,
      email: true,
      email_verified: true,
      created_at: true,
      last_used_at: true,
    },
  },
  {
    table: 'totp_recovery_codes',
    kind: 'totpRecoveryCode',
    entity: 'users',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      // Keyed with the instance key below: of no use without it.
      code_hash: { secret: 'plain', without: DROP_ROW },
      secret_hash: true,
      used_at: true,
      created_at: true,
    },
  },
  {
    table: 'instance_keys',
    kind: 'instanceKey',
    entity: 'system',
    v: 1,
    key: ['name'],
    columns: { name: true, value: { secret: 'enc', without: DROP_ROW }, created_at: true },
  },
  {
    table: 'system_settings',
    kind: 'systemSetting',
    entity: 'system',
    v: 1,
    key: ['key'],
    // The system email password sits inside a JSON value: handled by `systemEmailSecret` (backup/export.ts).
    columns: { key: true, value: true, updated_at: true },
    where: `key <> 'backup_restored'`,
  },
  {
    table: 'signatures',
    kind: 'signature',
    entity: 'signatures',
    v: 1,
    key: ['id'],
    columns: { id: true, user_id: true, name: true, html: true, created_at: true, updated_at: true },
  },
  {
    table: 'signature_images',
    kind: 'signatureImage',
    entity: 'signatures',
    v: 1,
    // Those no signature names any more are cleaned up every few hours.
    byPeople: NONE,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      content_type: true,
      data: { file: true },
      width: true,
      height: true,
      created_at: true,
    },
  },
  {
    table: 'email_accounts',
    kind: 'account',
    entity: 'accounts',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      name: true,
      email_address: true,
      color: true,
      protocol: true,
      imap_host: true,
      imap_port: true,
      imap_tls: true,
      smtp_host: true,
      smtp_port: true,
      smtp_tls: true,
      auth_user: true,
      auth_pass: { secret: 'enc' },
      oauth_provider: true,
      oauth_access_token: { secret: 'enc' },
      oauth_refresh_token: { secret: 'enc' },
      oauth_token_expiry: true,
      enabled: true,
      sync_error: true,
      created_at: true,
      sort_order: true,
      folder_mappings: true,
      imap_skip_tls_verify: true,
      signature: true,
      sender_name: true,
      categorization_enabled: true,
      oauth_public_client: true,
      include_in_unified_inbox: true,
      smtp_auth_user: true,
      smtp_auth_pass: { secret: 'enc' },
      auto_cc_addresses: true,
      auto_bcc_addresses: true,
      signature_enabled: true,
      icon: true,
      oauth_client_id: true,
      oauth_tenant_id: true,
      sync_error_code: true,
      notifications_muted: true,
      signature_id: true,
    },
    dropped: {
      last_sync: 'the mail cache is not carried: the account syncs again',
      trusted_authserv_id: 'learnt again from the mail the account syncs',
    },
    onExport: (row, withSecrets) => {
      row.sync_error = withSecrets
        ? null
        : 'Restored from a backup without passwords: enter the password again.';
      row.sync_error_code = withSecrets ? null : 'auth_failed';
    },
  },
  {
    table: 'email_account_verifications',
    kind: 'accountAddressProof',
    entity: 'accounts',
    v: 1,
    key: ['account_id'],
    // Only the proofs already made: a code waiting for its answer is sent again.
    where: 'verified_at IS NOT NULL',
    columns: {
      account_id: true,
      user_id: true,
      address: true,
      account_email: true,
      verified_at: true,
      attempts: true,
    },
    dropped: {
      code_hash: 'a code waiting for its answer, of this instance',
      code_expires_at: 'a code waiting for its answer, of this instance',
    },
  },
  {
    table: 'account_aliases',
    kind: 'accountAlias',
    entity: 'accounts',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      account_id: true,
      name: true,
      email: true,
      reply_to: true,
      signature: true,
      created_at: true,
      signature_id: true,
    },
  },
  {
    // A JMAP account's session (the JMAP plan): without it the restored account cannot sync. The mail it
    // synced is not carried (jmap_emails, folders, messages): a restore syncs it again under a new epoch, so a
    // ref read before the backup (a snoozed message, an open tab) can never name another Email. `next_uid`
    // goes on from where it was, so no UID ever names two Emails either.
    table: 'jmap_accounts',
    kind: 'jmapAccount',
    entity: 'accounts',
    v: 1,
    key: ['account_id'],
    columns: {
      account_id: true,
      session_url: true,
      jmap_account_id: true,
      epoch: true,
      next_uid: true,
      created_at: true,
    },
    dropped: {
      mailbox_state: 'sync state: the restored account syncs again from nothing',
      email_state: 'sync state: the restored account syncs again from nothing',
      submission_state: 'sync state: the restored account syncs again from nothing',
      last_push_at: 'sync bookkeeping',
      last_full_check_at: 'sync bookkeeping',
      updated_at: 'sync bookkeeping',
    },
    // The restored mail is synced again under a new epoch: every folder's UIDVALIDITY changes.
    onExport: (row) => {
      row.epoch = Number(row.epoch ?? 0) + 1;
    },
  },
  {
    table: 'account_notification_folders',
    kind: 'accountNotificationFolders',
    entity: 'accounts',
    v: 1,
    key: ['account_id'],
    columns: { account_id: true, folders: true },
  },
  {
    table: 'account_notification_places',
    kind: 'accountNotificationPlaces',
    entity: 'accounts',
    v: 1,
    key: ['account_id'],
    columns: { account_id: true, places: true },
  },
  {
    table: 'oauth_account_identities',
    kind: 'oauthAccountIdentity',
    entity: 'accounts',
    v: 1,
    key: ['account_id'],
    columns: { account_id: true, provider: true, subject: true, updated_at: true },
  },
  {
    table: 'mail_autoreply_settings',
    kind: 'mailAutoreply',
    entity: 'accounts',
    v: 1,
    key: ['account_id'],
    columns: {
      account_id: true,
      user_id: true,
      enabled: true,
      start_date: true,
      end_date: true,
      time_zone: true,
      subject_mode: true,
      subject: true,
      body_text: true,
      body_html: true,
      interval_days: true,
      mode: true,
      engine: true,
      engine_reason: true,
      enabled_at: true,
      scan_cursor: true,
      updated_at: true,
      sieve_pending: true,
      sieve_retry_at: true,
      sieve_failed_pass: true,
    },
  },
  {
    table: 'folder_sync_exclusions',
    kind: 'folderSyncExclusion',
    entity: 'accounts',
    v: 1,
    key: ['account_id', 'path'],
    columns: { account_id: true, path: true, created_at: true },
  },
  {
    table: 'inbox_rules',
    kind: 'rule',
    entity: 'rules',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      account_id: true,
      name: true,
      enabled: true,
      stop_processing: true,
      priority: true,
      condition_logic: true,
      conditions: true,
      actions: true,
      created_at: true,
      updated_at: true,
    },
  },
  {
    table: 'block_list',
    kind: 'blockedSender',
    entity: 'rules',
    v: 1,
    key: ['id'],
    columns: { id: true, user_id: true, email_address: true, created_at: true },
  },
  {
    table: 'caldav_accounts',
    kind: 'caldavAccount',
    entity: 'calendars',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      name: true,
      server_url: true,
      username: true,
      password: { secret: 'enc', without: '' },
      interval_min: true,
      last_sync_at: true,
      last_error: true,
      created_at: true,
      calendar_addresses: true,
    },
  },
  {
    table: 'calendars',
    kind: 'calendar',
    entity: 'calendars',
    v: 1,
    // The sync of the calendar accounts; the server they come from keeps them.
    byPeople: NONE,
    key: ['id'],
    columns: {
      id: true,
      account_id: true,
      user_id: true,
      url: true,
      name: true,
      server_color: true,
      color: true,
      visible: true,
      read_only: true,
      ctag: true,
      display_name: true,
      ignored: true,
    },
  },
  {
    table: 'chat_decorations',
    kind: 'chatDecoration',
    entity: 'users',
    v: 1,
    key: ['user_id'],
    columns: { user_id: true, worn: true, updated_at: true },
    dropped: { org_id: 'the organisation of the user, filled by a trigger when the row is written' },
  },
  {
    table: 'calendar_reminder_mutes',
    kind: 'calendarReminderMute',
    entity: 'calendars',
    v: 1,
    key: ['calendar_id'],
    columns: { calendar_id: true, user_id: true },
  },
  {
    table: 'caldav_account_reminder_mutes',
    kind: 'caldavAccountReminderMute',
    entity: 'calendars',
    v: 1,
    key: ['account_id'],
    columns: { account_id: true, user_id: true },
  },
  {
    table: 'calendar_events',
    kind: 'calendarEvent',
    entity: 'calendars',
    v: 1,
    // The sync of the calendar accounts; the server they come from keeps them.
    byPeople: NONE,
    key: ['id'],
    columns: {
      id: true,
      calendar_id: true,
      user_id: true,
      href: true,
      etag: true,
      uid: true,
      ical: true,
      range_start: true,
      range_end: true,
      updated_at: true,
    },
  },
  {
    table: 'calendar_invite_replies',
    kind: 'calendarInviteReply',
    entity: 'calendars',
    v: 1,
    key: ['user_id', 'uid', 'recurrence_id'],
    columns: {
      user_id: true,
      uid: true,
      recurrence_id: true,
      sequence: true,
      partstat: true,
      summary: true,
      answered_at: true,
    },
  },
  {
    table: 'calendar_shares',
    kind: 'calendarShare',
    entity: 'calendars',
    v: 1,
    key: ['id'],
    columns: { id: true, calendar_id: true, email: true, permission: true, status: true, created_at: true },
  },
  {
    table: 'calendar_share_recipients',
    kind: 'calendarShareRecipient',
    entity: 'calendars',
    v: 1,
    // Bound to a user when an address is proven, not when a calendar is shared.
    byPeople: NONE,
    key: ['share_id'],
    columns: { share_id: true, user_id: true },
  },
  {
    table: 'calendar_subscriptions',
    kind: 'calendarSubscription',
    entity: 'calendars',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      url_enc: { secret: 'enc', without: DROP_ROW },
      url_hash: true,
      host: true,
      name: true,
      display_name: true,
      color: true,
      visible: true,
      ignored: true,
      created_at: true,
    },
    dropped: {
      etag: 'the events are not carried: the restored subscription fetches its feed in full',
      last_modified: 'the events are not carried: the restored subscription fetches its feed in full',
      last_refresh_at: 'state of the fetches of this instance',
      last_error: 'state of the fetches of this instance',
      failures: 'state of the fetches of this instance',
      next_refresh_at: 'state of the fetches of this instance: due at once after a restore',
    },
  },
  {
    table: 'address_books',
    kind: 'addressBook',
    entity: 'contacts',
    v: 1,
    // Made for the senders of incoming mail.
    byPeople: `name <> 'Personal'`,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      name: true,
      description: true,
      color: true,
      sync_token: true,
      created_at: true,
      updated_at: true,
    },
  },
  {
    table: 'contacts',
    kind: 'contact',
    entity: 'contacts',
    v: 1,
    // The senders of incoming mail are added by themselves.
    byPeople: `is_auto = false`,
    key: ['id'],
    columns: {
      id: true,
      address_book_id: true,
      user_id: true,
      uid: true,
      vcard: true,
      etag: true,
      display_name: true,
      first_name: true,
      last_name: true,
      primary_email: true,
      emails: true,
      phones: true,
      organization: true,
      notes: true,
      photo_data: true,
      is_auto: true,
      send_count: true,
      last_sent: true,
      created_at: true,
      updated_at: true,
    },
  },
  {
    table: 'contact_groups',
    kind: 'contactGroup',
    entity: 'contacts',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      address_book_id: true,
      uid: true,
      name: true,
      source: true,
      created_at: true,
      updated_at: true,
    },
  },
  {
    table: 'contact_group_members',
    kind: 'contactGroupMember',
    entity: 'contacts',
    v: 1,
    key: ['group_id', 'contact_id'],
    columns: { group_id: true, contact_id: true },
  },
  {
    table: 'carddav_accounts',
    kind: 'carddavAccount',
    entity: 'contacts',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      name: true,
      server_url: true,
      username: true,
      password: { secret: 'enc', without: '' },
      last_sync_at: true,
      last_error: true,
      created_at: true,
    },
    // The cached cards are not carried: the next sync fetches every card again.
    onExport: (row) => {
      row.last_sync_at = null;
    },
  },
  {
    table: 'carddav_books',
    kind: 'carddavBook',
    entity: 'contacts',
    v: 1,
    // The sync of the address book accounts.
    byPeople: NONE,
    key: ['id'],
    columns: {
      id: true,
      account_id: true,
      user_id: true,
      url: true,
      name: true,
      description: true,
      read_only: true,
      sync_state: true,
      last_error: true,
    },
    onExport: (row) => {
      row.sync_state = null;
    },
  },
  {
    table: 'pgp_keys',
    kind: 'pgpKey',
    entity: 'pgp',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      account_id: true,
      fingerprint: true,
      emails: true,
      user_ids: true,
      algorithm: true,
      armored_public: true,
      // Already protected by the user's passphrase or login (client side); still kept out of the clear lines.
      armored_private: { secret: 'plain', without: DROP_ROW },
      key_created_at: true,
      created_at: true,
      protection: true,
      auto_email: true,
      stale_at: true,
    },
  },
  {
    table: 'pgp_public_keys',
    kind: 'pgpPublicKey',
    entity: 'pgp',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      email: true,
      fingerprint: true,
      armored: true,
      source: true,
      verified: true,
      first_seen: true,
      last_seen: true,
      auto_collected: true,
    },
  },
  {
    table: 'scheduled_messages',
    kind: 'scheduledMessage',
    entity: 'scheduled',
    v: 1,
    // They leave at their time.
    byPeople: NONE,
    key: ['id'],
    // Only messages still waiting: one being sent or of unknown outcome could go out twice.
    where: SCHEDULED_ACTIVE,
    columns: {
      id: true,
      user_id: true,
      account_id: true,
      client_key: true,
      status: true,
      send_at: true,
      due_at: true,
      time_zone: true,
      version: true,
      summary_enc: { secret: 'sealed', without: DROP_ROW },
      payload_enc: { secret: 'sealed', without: DROP_ROW },
      payload_bytes: true,
      attachment_bytes: true,
      attempts: true,
      pause_reason: true,
      status_before: true,
      failure_code: true,
      sent_late: true,
      created_at: true,
      updated_at: true,
    },
    dropped: {
      content: 'hashes under a key of this instance, to recognise a retry',
      claim_token: 'a claim of the sender of this instance',
      claimed_at: 'a claim of the sender of this instance',
      smtp_started_at: 'only for messages being sent, which are not carried',
      smtp_accepted_at: 'only for messages being sent, which are not carried',
      edit_token: 'an edit lease of a browser of this instance',
      edit_lease_until: 'an edit lease of a browser of this instance',
      result_enc: 'only for sent messages, which are not carried',
      sent_at: 'only for sent messages, which are not carried',
      purge_after: 'only for finished messages, which are not carried',
    },
    aad: {
      summary_enc: (r) => scheduledAad.summary(r as never),
      payload_enc: (r) => scheduledAad.payload(r as never),
    },
    onExport: (row) => {
      // An edit in progress belongs to a browser of this instance: the message waits again.
      if (row.status === 'editing') {
        row.status = row.status_before ?? 'scheduled';
        row.status_before = null;
      }
    },
  },
  {
    table: 'scheduled_message_attachments',
    kind: 'scheduledAttachmentChunk',
    entity: 'scheduled',
    v: 1,
    // They leave with their message.
    byPeople: NONE,
    key: ['scheduled_id', 'attachment_index', 'chunk_index'],
    where: `scheduled_id IN (SELECT id FROM scheduled_messages WHERE ${SCHEDULED_ACTIVE})`,
    columns: {
      scheduled_id: true,
      attachment_index: true,
      chunk_index: true,
      meta_enc: { secret: 'sealed', without: DROP_ROW },
      data_enc: { secret: 'sealed', without: DROP_ROW },
    },
    aad: {
      meta_enc: (r, ctx) =>
        scheduledAad.meta(String(r.scheduled_id), Number(r.attachment_index), version(r, ctx)),
      data_enc: (r, ctx) =>
        scheduledAad.chunk(
          String(r.scheduled_id),
          Number(r.attachment_index),
          Number(r.chunk_index),
          version(r, ctx),
        ),
    },
  },
  {
    table: 'snoozed_messages',
    kind: 'snoozedMessage',
    entity: 'snoozed',
    v: 1,
    // They come back at their time.
    byPeople: NONE,
    key: ['id'],
    columns: {
      id: true,
      user_id: true,
      account_id: true,
      message_id_header: true,
      original_folder: true,
      snooze_until: true,
      snoozed_folder: true,
      created_at: true,
    },
  },
];

function version(r: Row, ctx: { versionOf(id: string): number | undefined }): number {
  const v = ctx.versionOf(String(r.scheduled_id));
  if (v === undefined) throw new Error('attachment chunk without its scheduled message');
  return v;
}

/** Tables a backup leaves out, and why (specs/api/admin.md#backup-content). */
export const EXCLUDED: Readonly<Record<string, string>> = {
  sessions: 'sign-ins of this instance',
  user_session_epochs: 'sign-ins of this instance',
  mail_autoreply_log: 'who got an out-of-office reply from this instance, and when',
  user_totp_steps: 'replay guard of the two-factor codes used on this instance',
  address_verification_sends: 'send limits of the address codes of this instance',
  calendar_share_recipients_backfill: 'one-time migration marker of this instance',
  sync_changes: 'change feed of the mobile clients: its triggers write it again as the restore writes',
  sync_change_horizons: 'change feed of the mobile clients',
  trusted_devices: 'tied to a browser',
  device_tokens: 'tied to a device',
  device_token_history: 'tied to a device',
  send_idempotency: 'retry guard of the sends of this instance (24 h)',
  account_deletions: 'pending account deletions of this instance: asked again after a restore',
  push_subscriptions: 'tied to a browser and to the VAPID key of the .env',
  push_subscription_sign_ins: 'the sign-in each push_subscriptions belongs to',
  push_devices: 'tied to a device and to the push relay',
  push_device_features: 'what each install of push_devices can show: registered again with it',
  passkeys: 'bound to the domain: users sign in with their password and add their passkeys again',
  api_tokens: 'credentials of this instance: users make their API tokens again',
  password_reset_tokens: 'short-lived token',
  email_otp_tokens: 'short-lived token',
  recovery_email_changes: 'pending confirmation link',
  invites: 'pending invite links',
  auth_events: 'security log of this instance',
  auth_event_details: 'security log of this instance',
  user_mfa_exemptions: 'temporary, while an account is prepared: a restored server asks for two-factor again',
  user_notifications: 'notification feed, not setup',
  folders: 'mail cache: resynced from IMAP',
  messages: 'mail cache: resynced from IMAP',
  message_pins: 'pins of cached messages: they go with the mail cache (a restore does not keep them)',
  mail_invites: 'mail cache: resynced from IMAP',
  unfetchable_uids: 'mail cache: resynced from IMAP',
  body_index_skips: 'mail cache: the body indexer decides again',
  mail_inline_images: 'mail cache: the images of the stored bodies, fetched again with them',
  message_embeddings: 'derived from the mail cache: the semantic indexer computes them again',
  pending_flag_pushes: 'mail cache: resynced from IMAP',
  jmap_emails: 'mail cache: resynced from JMAP under a new epoch (jmap_accounts.epoch + 1)',
  jmap_mailboxes: 'mail cache: resynced from JMAP',
  inbox_rule_forwards: 'forward queue of cached messages',
  mail_attachment_uploads: 'uploads waiting for a send',
  carddav_cards: 'cache of remote address books: resynced',
  calendar_public_links: 'public links are made again',
  calendar_subscription_events: 'copy of the subscribed feeds: fetched again from their address',
  calendar_event_search: 'search text of the events: rewritten by its trigger as the restore inserts them',
  calendar_reminder_pushes: 'reminders this instance already pushed (send guard, pruned after two days)',
  secure_messages: 'removed feature',
  secure_message_replies: 'removed feature',
  ai_conversations: 'chat history of the assistant: private to each user, not part of a backup',
  ai_conversation_messages: 'chat history of the assistant: private to each user, not part of a backup',
  chat_orgs: CHAT_V1,
  chat_org_members: CHAT_V1,
  chat_org_people: CHAT_V1,
  chat_conversations: CHAT_V1,
  chat_conversation_members: CHAT_V1,
  chat_messages: CHAT_V1,
  chat_webhooks: CHAT_V1,
  chat_presence_settings: CHAT_V1,
  chat_profile_photos: CHAT_V1,
  chat_profile_details: CHAT_V1,
  chat_member_addresses: CHAT_V1,
  chat_attachments: CHAT_V1,
  chat_reactions: CHAT_V1,
  chat_message_edits: CHAT_V1,
  chat_message_replies: CHAT_V1,
  chat_voice_notes: CHAT_V1,
  chat_posts_channels: CHAT_V1,
  chat_post_meta: CHAT_V1,
  chat_rooms: CHAT_V1,
  chat_room_members: CHAT_V1,
  chat_bots: CHAT_V1,
  chat_bot_commands: CHAT_V1,
  chat_bot_channels: CHAT_V1,
  chat_bot_messages: CHAT_V1,
  chat_conversation_settings: CHAT_V1,
  chat_room_hidden: CHAT_V1,
  chat_link_previews: CHAT_V1,
  sent_seals:
    'fingerprints of the mails sent in the last 30 days: they serve the mail cache, which is not carried',
  sender_server_votes: 'the name of the receiving server is learnt again from the mail the account syncs',
  sender_account_state: 'the rule number of the sender checks: they start again with the mail cache',
  sent_seal_claims: 'what a seal gave to a receiving account: as above',
  ai_codex_credentials: AI_REMOVED,
  ai_codex_device_flows: AI_REMOVED,
  user_ai_settings: AI_REMOVED,
  integration_config: 'OAuth clients of the admin page: entered again after a restore',
  category_list_sources: 'V1.1 categories',
  schema_migrations: 'schema bookkeeping of this instance',
};

export const RECORD_BY_KIND: ReadonlyMap<string, RecordSpec> = new Map(RECORDS.map((r) => [r.kind, r]));

/** Every entity file name, in order. */
export const ENTITIES: readonly string[] = [...new Set(RECORDS.map((r) => r.entity))];

export type ColumnTypes = Map<string, Map<string, string>>;

/** `data_type` of every column of the public schema, by table. */
export async function columnTypes(db: Database): Promise<ColumnTypes> {
  const { rows } = await sql<{ table_name: string; column_name: string; data_type: string }>`
    SELECT c.table_name, c.column_name, c.data_type
      FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE'`.execute(db);
  const out: ColumnTypes = new Map();
  for (const r of rows) {
    let table = out.get(r.table_name);
    if (!table) {
      table = new Map();
      out.set(r.table_name, table);
    }
    table.set(r.column_name, r.data_type);
  }
  return out;
}

/** Tables and columns of the schema the backup has no decision for (`table` or `table.column`). */
export function unclassified(types: ColumnTypes): string[] {
  const out: string[] = [];
  const byTable = new Map(RECORDS.map((r) => [r.table, r]));
  for (const [table, cols] of types) {
    const spec = byTable.get(table);
    if (!spec) {
      if (!(table in EXCLUDED)) out.push(table);
      continue;
    }
    for (const col of cols.keys()) {
      if (!(col in spec.columns) && !(col in (spec.dropped ?? {}))) out.push(`${table}.${col}`);
    }
  }
  return out.sort();
}
