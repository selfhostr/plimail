// What a backup holds (specs/api/admin.md#backup-content): every table of the schema is either one of the
// record kinds below, with the columns it carries, or excluded with a reason. A table or a column that is
// neither fails the test in tables.test.ts and makes `admin.backupCheck` answer 500, so a migration that adds
// one has to decide. Ids are kept as they are: a replace restore starts from an emptied instance, and ids
// are referenced from places a remap would miss (preferences, signature HTML, sealed scheduled messages).

import type { Database } from '@plimail/core';
import { aad as scheduledAad } from '@plimail/smtp';
import { type RawBuilder, sql } from 'kysely';

/** How a secret column is carried. `enc`: `enc:v1` under ENCRYPTION_KEY, decrypted out and re-encrypted in.
 * `plain`: kept as stored (a hash, a key the client already protects). `sealed`: scheduled-send bytes. */
export type SecretCodec = 'enc' | 'plain' | 'sealed';

/** The row is left out of a backup without secrets (it is of no use without the column). */
export const DROP_ROW = Symbol('drop row');

export type ColumnSpec = {
  secret?: SecretCodec;
  /** The value a backup without secrets carries instead (default null), or DROP_ROW. */
  without?: unknown;
  /** Bytes moved to `files/<kind>/<first key column>` instead of the line. */
  file?: true;
  /** In a streamed record: bytes that follow the line in slices, or null when the backup is made without them. */
  bytes?: true;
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
  /**
   * The rows do not wait in memory: they go to `chat/<n>.enc`, a few at a time (backup/chat.ts). No secret column, and
   * an insert order like the others'.
   */
  streamed?: true;
  /** The column numbered by an identity: written as it was, then its sequence goes on from the highest. */
  identity?: string;
  /**
   * For a row of a conversation of the team chat: the id of that conversation (SQL expression, constants only). Those of a
   * private one are left out of a backup without secrets.
   */
  conversation?: string;
  /** Additional data of the `sealed` columns. */
  aad?: Record<string, SealedAad>;
  /** Changes a row on its way out (`withSecrets` false: the secret columns are already blanked). */
  onExport?: (row: Row, withSecrets: boolean) => void;
};

const AI_REMOVED = 'AI is removed (the V1 plan)';
const NONE = 'false';
/**
 * The conversations that are not private: the teams (channels, posts and bot channels), which the administrators of the
 * organisation are always in. Any other kind, one still to come included, is private until it is named here.
 */
export const SHARED_CONVERSATIONS = `SELECT id FROM chat_conversations WHERE kind = 'team'`;
export const SHARED_KIND = 'team';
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
    table: 'account_promotions',
    kind: 'accountPromotions',
    entity: 'accounts',
    v: 1,
    key: ['account_id'],
    columns: { account_id: true, mode: true, folder: true, enabled_at: true },
  },
  {
    // The memory of what was filed goes with the setting: without it a restored server could file again a mail its
    // owner took out of the folder.
    table: 'promotion_moves',
    kind: 'promotionMove',
    entity: 'accounts',
    v: 1,
    key: ['account_id', 'message_id'],
    columns: {
      account_id: true,
      message_id: true,
      state: true,
      by_person: true,
      moved_at: true,
      returned_at: true,
      missing_since: true,
    },
    byPeople: NONE,
  },
  {
    table: 'promotion_senders',
    kind: 'promotionSender',
    entity: 'rules',
    v: 1,
    key: ['user_id', 'address'],
    columns: { user_id: true, address: true, place: true, previous_place: true, updated_at: true },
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
    // The team chat (specs/api/admin.md#backup-team-chat). Its private conversations are only in a backup with secrets. The small tables first, then what hangs from a message, streamed.
    table: 'chat_orgs',
    kind: 'chatOrg',
    entity: 'chat',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      name: true,
      created_at: true,
    },
  },
  {
    // Before the members: their trigger finds each of them here already.
    table: 'chat_org_people',
    kind: 'chatPerson',
    entity: 'chat',
    v: 1,
    key: ['org_id', 'user_id'],
    columns: {
      org_id: true,
      user_id: true,
      external: true,
      created_at: true,
    },
  },
  {
    table: 'chat_org_members',
    kind: 'chatMember',
    entity: 'chat',
    v: 1,
    key: ['org_id', 'user_id'],
    columns: {
      org_id: true,
      user_id: true,
      role: true,
      created_at: true,
    },
  },
  {
    // After the people of the organisations: its trigger reads the organisation of the user there.
    table: 'chat_decorations',
    kind: 'chatDecoration',
    entity: 'users',
    v: 1,
    key: ['user_id'],
    columns: { user_id: true, worn: true, updated_at: true },
    dropped: { org_id: 'the organisation of the user, filled by a trigger when the row is written' },
  },
  {
    table: 'chat_member_addresses',
    kind: 'chatMemberAddress',
    entity: 'chat',
    v: 1,
    key: ['org_id', 'user_id'],
    columns: {
      org_id: true,
      user_id: true,
      address: true,
    },
  },
  {
    table: 'chat_presence_settings',
    kind: 'chatPresence',
    entity: 'chat',
    v: 1,
    key: ['user_id'],
    columns: {
      user_id: true,
      status: true,
      calendar_dnd: true,
      updated_at: true,
    },
  },
  {
    table: 'chat_profile_photos',
    kind: 'chatPhoto',
    entity: 'chat',
    v: 1,
    key: ['user_id'],
    columns: {
      user_id: true,
      image: { file: true },
      etag: true,
      updated_at: true,
    },
  },
  {
    table: 'chat_profile_details',
    kind: 'chatProfile',
    entity: 'chat',
    v: 1,
    key: ['user_id'],
    columns: {
      user_id: true,
      status_text: true,
      status_emoji: true,
      status_expires_at: true,
      job_title: true,
      updated_at: true,
    },
  },
  {
    table: 'chat_conversations',
    conversation: 'id',
    kind: 'chatConversation',
    entity: 'chat',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      org_id: true,
      kind: true,
      name: true,
      direct_key: true,
      created_by: true,
      created_at: true,
      last_message_at: true,
    },
  },
  {
    table: 'chat_conversation_members',
    conversation: 'conversation_id',
    kind: 'chatConversationMember',
    entity: 'chat',
    v: 1,
    key: ['conversation_id', 'user_id'],
    columns: {
      org_id: true,
      conversation_id: true,
      user_id: true,
      last_read_seq: true,
      joined_at: true,
      // Absent from an older backup: nothing is new then.
      unopened: true,
      // Absent from an older backup: nobody had deleted a direct message for themselves.
      cleared_seq: true,
    },
  },
  {
    table: 'chat_conversation_settings',
    conversation: 'conversation_id',
    kind: 'chatConversationSettings',
    entity: 'chat',
    v: 1,
    key: ['conversation_id', 'user_id'],
    columns: {
      conversation_id: true,
      user_id: true,
      notifications: true,
      hidden: true,
      everywhere: true,
    },
  },
  {
    table: 'chat_posts_channels',
    conversation: 'conversation_id',
    kind: 'chatPostsChannel',
    entity: 'chat',
    v: 1,
    key: ['conversation_id'],
    columns: {
      conversation_id: true,
      org_id: true,
      created_at: true,
    },
  },
  {
    // Without its token an address is worth nothing, and none can be given again: another webhook is made.
    table: 'chat_webhooks',
    conversation: 'conversation_id',
    kind: 'chatWebhook',
    entity: 'chat',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      org_id: true,
      conversation_id: true,
      name: true,
      token_hash: { secret: 'plain', without: DROP_ROW },
      created_by: true,
      created_at: true,
      last_used_at: true,
    },
  },
  {
    // Without its token a bot comes back off, until it is given a new one (backup/restore.ts, `normalized`).
    table: 'chat_bots',
    kind: 'chatBot',
    entity: 'chat',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      org_id: true,
      name: true,
      prefix: true,
      token_hash: { secret: 'plain' },
      enabled: true,
      created_by: true,
      created_at: true,
    },
    dropped: { last_seen_at: 'activity, not setup' },
    onExport: (row) => {
      if (!row.token_hash) row.enabled = false;
    },
  },
  {
    table: 'chat_bot_commands',
    kind: 'chatBotCommand',
    entity: 'chat',
    v: 1,
    // A bot says its commands again each time it starts.
    byPeople: NONE,
    key: ['bot_id', 'name'],
    columns: {
      bot_id: true,
      name: true,
      description: true,
      usage: true,
      position: true,
    },
  },
  {
    table: 'chat_bot_channels',
    conversation: 'conversation_id',
    kind: 'chatBotChannel',
    entity: 'chat',
    v: 1,
    key: ['org_id'],
    columns: {
      org_id: true,
      conversation_id: true,
      created_at: true,
    },
  },
  {
    table: 'chat_rooms',
    kind: 'chatRoom',
    entity: 'chat',
    v: 1,
    key: ['id'],
    columns: {
      id: true,
      org_id: true,
      name: true,
      access: true,
      max_participants: true,
      created_by: true,
      created_at: true,
    },
  },
  {
    table: 'chat_room_members',
    kind: 'chatRoomMember',
    entity: 'chat',
    v: 1,
    key: ['room_id', 'user_id'],
    columns: {
      org_id: true,
      room_id: true,
      user_id: true,
      joined_at: true,
    },
  },
  {
    table: 'chat_room_hidden',
    kind: 'chatRoomHidden',
    entity: 'chat',
    v: 1,
    key: ['room_id', 'user_id'],
    columns: {
      room_id: true,
      user_id: true,
    },
  },
  {
    table: 'chat_messages',
    conversation: 'conversation_id',
    kind: 'chatMessage',
    entity: 'chat',
    v: 1,
    streamed: true,
    // People write all day: a plan of restore is not refused for a message, here nor below.
    byPeople: NONE,
    identity: 'seq',
    key: ['seq'],
    columns: {
      id: true,
      seq: true,
      org_id: true,
      conversation_id: true,
      author_id: true,
      webhook_id: true,
      source: true,
      author_name: true,
      body: true,
      card: true,
      mentions: true,
      created_at: true,
    },
    // Without secrets the webhooks are not carried; the message keeps its name.
    onExport: (row, withSecrets) => {
      if (!withSecrets) row.webhook_id = null;
    },
  },
  {
    table: 'chat_message_edits',
    conversation: 'conversation_id',
    kind: 'chatMessageEdit',
    entity: 'chat',
    v: 1,
    streamed: true,
    byPeople: NONE,
    key: ['message_id'],
    columns: {
      message_id: true,
      org_id: true,
      conversation_id: true,
      edited_at: true,
      deleted_at: true,
      edited_by: true,
    },
  },
  {
    table: 'chat_message_replies',
    conversation: 'conversation_id',
    kind: 'chatReply',
    entity: 'chat',
    v: 1,
    streamed: true,
    byPeople: NONE,
    key: ['message_id'],
    columns: {
      message_id: true,
      org_id: true,
      conversation_id: true,
      reply_to: true,
    },
  },
  {
    table: 'chat_post_meta',
    conversation: 'conversation_id',
    kind: 'chatPost',
    entity: 'chat',
    v: 1,
    streamed: true,
    byPeople: NONE,
    key: ['message_id'],
    columns: {
      message_id: true,
      org_id: true,
      conversation_id: true,
      title: true,
      parent_id: true,
    },
  },
  {
    table: 'chat_bot_messages',
    conversation: '(SELECT m.conversation_id FROM chat_messages m WHERE m.id = message_id)',
    kind: 'chatBotMessage',
    entity: 'chat',
    v: 1,
    streamed: true,
    byPeople: NONE,
    key: ['message_id'],
    columns: {
      message_id: true,
      bot_id: true,
    },
  },
  {
    table: 'chat_reactions',
    conversation: 'conversation_id',
    kind: 'chatReaction',
    entity: 'chat',
    v: 1,
    streamed: true,
    byPeople: NONE,
    key: ['message_id', 'user_id', 'emoji'],
    columns: {
      org_id: true,
      conversation_id: true,
      message_id: true,
      user_id: true,
      emoji: true,
      created_at: true,
    },
  },
  {
    table: 'chat_link_previews',
    conversation: 'conversation_id',
    kind: 'chatLinkPreview',
    entity: 'chat',
    v: 1,
    streamed: true,
    byPeople: NONE,
    key: ['id'],
    columns: {
      id: true,
      message_id: true,
      org_id: true,
      conversation_id: true,
      position: true,
      url: true,
      site_name: true,
      title: true,
      description: true,
      video: true,
      image_url: true,
      image_width: true,
      image_height: true,
      removed: true,
      created_at: true,
    },
  },
  {
    table: 'chat_attachments',
    conversation: 'conversation_id',
    kind: 'chatFile',
    entity: 'chat',
    v: 1,
    streamed: true,
    byPeople: NONE,
    // One not sent yet is deleted after a day.
    where: 'message_id IS NOT NULL',
    key: ['id'],
    columns: {
      id: true,
      org_id: true,
      conversation_id: true,
      message_id: true,
      uploaded_by: true,
      filename: true,
      content_type: true,
      size: true,
      width: true,
      height: true,
      data: { bytes: true },
      created_at: true,
    },
  },
  {
    table: 'chat_voice_notes',
    conversation: 'conversation_id',
    kind: 'chatVoiceNote',
    entity: 'chat',
    v: 1,
    streamed: true,
    byPeople: NONE,
    where: 'attachment_id IN (SELECT id FROM chat_attachments WHERE message_id IS NOT NULL)',
    key: ['attachment_id'],
    columns: {
      attachment_id: true,
      org_id: true,
      conversation_id: true,
      duration_ms: true,
      waveform: true,
      status: true,
      transcript: true,
      language: true,
      words: true,
      summary: true,
      created_at: true,
      updated_at: true,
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
  create_keys: 'retry guard of the events and contacts created on this instance (30 days)',
  calendar_untold_replies: 'answers whose mail failed on this instance, sent again when given again',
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
  sent_seals:
    'fingerprints of the mails sent in the last 30 days: they serve the mail cache, which is not carried',
  sender_server_votes: 'the name of the receiving server is learnt again from the mail the account syncs',
  sender_account_state: 'the rule number of the sender checks: they start again with the mail cache',
  newsletter_senders:
    'what was asked of newsletter senders, read beside the mail cache: it starts again with it',
  sent_seal_claims: 'what a seal gave to a receiving account: as above',
  ai_codex_credentials: AI_REMOVED,
  ai_codex_device_flows: AI_REMOVED,
  user_ai_settings: AI_REMOVED,
  integration_config: 'OAuth clients of the admin page: entered again after a restore',
  category_list_sources: 'V1.1 categories',
  schema_migrations: 'schema bookkeeping of this instance',
  backup_chunks: 'a backup file on its way out or in',
};

export const RECORD_BY_KIND: ReadonlyMap<string, RecordSpec> = new Map(RECORDS.map((r) => [r.kind, r]));

/** The records written as lines of the archive, and those of the streamed part, each in insert order. */
export const SETUP_RECORDS: readonly RecordSpec[] = RECORDS.filter((r) => !r.streamed);
export const STREAMED_RECORDS: readonly RecordSpec[] = RECORDS.filter((r) => r.streamed);

/** Every entity file name, in order. */
export const ENTITIES: readonly string[] = [...new Set(SETUP_RECORDS.map((r) => r.entity))];

/** The SQL condition on the rows of a backup, with or without the private conversations. */
export const carried = (r: RecordSpec, withPrivate: boolean): string =>
  [r.where, !withPrivate && r.conversation && `${r.conversation} IN (${SHARED_CONVERSATIONS})`]
    .filter(Boolean)
    .map((c) => `(${c})`)
    .join(' AND ') || 'true';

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

/**
 * A column of the team chat as its record carries it: a time as text, to the microsecond (a Date keeps milliseconds, and
 * the files of a message are a microsecond apart, in their order), a list as a list whatever the driver makes of it.
 */
export function exactColumn(r: RecordSpec, column: string, types: ColumnTypes): RawBuilder<unknown> {
  const type = types.get(r.table)?.get(column);
  if (type === 'timestamp with time zone')
    return sql`to_char(${sql.ref(column)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ${sql.ref(column)}`;
  if (type === 'ARRAY') return sql`to_jsonb(${sql.ref(column)}) AS ${sql.ref(column)}`;
  return sql.ref(column);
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
