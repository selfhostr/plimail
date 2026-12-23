// The custom status and job title of a chat profile (specs/api/chat-profile.md, migration 0079_chat_profile_custom).
// One row per organisation member in `chat_profile_details`; an expired status stays in its row until the next
// change but is never returned. Every read of these columns goes through `detailsOf`.
import {
  CHAT_JOB_TITLE_MAX,
  CHAT_STATUS_MAX_DAYS,
  CHAT_STATUS_TEXT_MAX,
  type ChatCustomStatus,
  type ChatDecorationId,
  type ChatProfileUpdate,
} from '@plimail/contract';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { type DecorationRow, decorationColumns, wornOf } from './decorations.ts';

/**
 * The `chat_profile_details` columns a member query selects (`d` being the table, LEFT JOINed), and the
 * decoration's (`dc`, `chat_decorations`, LEFT JOINed on the same user).
 */
export type DetailsRow = DecorationRow & {
  status_text: string | null;
  status_emoji: string | null;
  status_expires_at: Date | string | null;
  job_title: string | null;
};

export const detailsColumns = sql`d.status_text, d.status_emoji, d.status_expires_at, d.job_title, ${decorationColumns}`;

/** What a member shows of their row: no status once it has expired. */
export function detailsOf(
  r: DetailsRow,
  now = Date.now(),
): { customStatus: ChatCustomStatus | null; jobTitle: string | null; decoration: ChatDecorationId | null } {
  const expires = r.status_expires_at === null ? null : new Date(r.status_expires_at);
  const live = (r.status_text || r.status_emoji) && (expires === null || expires.getTime() > now);
  return {
    customStatus: live
      ? {
          text: r.status_text ?? '',
          emoji: r.status_emoji,
          expiresAt: expires ? expires.toISOString() : null,
        }
      : null,
    jobTitle: r.job_title || null,
    decoration: wornOf(r),
  };
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const graphemes = (s: string): string[] => Array.from(segmenter.segment(s), (g) => g.segment);

/**
 * Trimmed, every run of white space made one space, control and invisible format characters removed (the zero
 * width joiner is kept: it joins the parts of an emoji).
 */
export function cleanText(s: string): string {
  return s
    .replace(/\p{Cc}/gu, ' ')
    .replace(/(?!‍)\p{Cf}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** One emoji: a single grapheme with a pictographic character, a flag (two regional indicators) or a keycap. */
export function isOneEmoji(s: string): boolean {
  const parts = graphemes(s);
  if (parts.length !== 1) return false;
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}{2}|⃣/u.test(s) && !/\p{Cc}|\s/u.test(s);
}

export type DetailsError = { code: string; error: string };

type Change = {
  status?: { text: string | null; emoji: string | null; expiresAt: Date | null } | null;
  jobTitle?: string | null;
};

/** The checked, cleaned change of a chat.updateProfile body, or the 400 to answer. */
export function parseUpdate(body: ChatProfileUpdate, now = Date.now()): Change | DetailsError {
  const out: Change = {};
  if (body.customStatus === null) out.status = null;
  else if (body.customStatus !== undefined) {
    const text = cleanText(body.customStatus.text ?? '');
    if (graphemes(text).length > CHAT_STATUS_TEXT_MAX) {
      return {
        code: 'chat_status_too_long',
        error: `The status may be at most ${CHAT_STATUS_TEXT_MAX} characters`,
      };
    }
    const emoji = (body.customStatus.emoji ?? '').trim();
    if (emoji && !isOneEmoji(emoji))
      return { code: 'chat_status_emoji_invalid', error: 'The status takes one emoji' };
    if (!text && !emoji) return { code: 'chat_status_empty', error: 'The status needs a text or an emoji' };
    let expiresAt: Date | null = null;
    if (body.customStatus.expiresAt) {
      expiresAt = new Date(body.customStatus.expiresAt);
      if (expiresAt.getTime() <= now)
        return { code: 'chat_status_expired', error: 'The status ends in the past' };
      if (expiresAt.getTime() > now + CHAT_STATUS_MAX_DAYS * 86_400_000) {
        return {
          code: 'chat_status_expiry_too_far',
          error: `The status may end at most ${CHAT_STATUS_MAX_DAYS} days from now`,
        };
      }
    }
    out.status = { text: text || null, emoji: emoji || null, expiresAt };
  }
  if (body.jobTitle !== undefined) {
    const title = body.jobTitle === null ? '' : cleanText(body.jobTitle);
    if (graphemes(title).length > CHAT_JOB_TITLE_MAX) {
      return {
        code: 'chat_job_title_too_long',
        error: `The job title may be at most ${CHAT_JOB_TITLE_MAX} characters`,
      };
    }
    out.jobTitle = title || null;
  }
  return out;
}

export const isDetailsError = (v: Change | DetailsError): v is DetailsError => 'code' in v;

/** Applies a checked change to the caller's row; false when they are no longer in an organisation. */
export async function saveDetails(db: Database, userId: string, change: Change): Promise<boolean> {
  const status = change.status;
  const setStatus = status !== undefined;
  const setTitle = change.jobTitle !== undefined;
  const { rows } = await sql<{ user_id: string }>`
    INSERT INTO chat_profile_details (user_id, status_text, status_emoji, status_expires_at, job_title)
    SELECT m.user_id, ${status?.text ?? null}, ${status?.emoji ?? null}, ${status?.expiresAt ?? null}::timestamptz,
      ${change.jobTitle ?? null}
    FROM chat_org_members m WHERE m.user_id = ${userId}::uuid
    ON CONFLICT (user_id) DO UPDATE SET
      status_text = ${setStatus ? sql`EXCLUDED.status_text` : sql`chat_profile_details.status_text`},
      status_emoji = ${setStatus ? sql`EXCLUDED.status_emoji` : sql`chat_profile_details.status_emoji`},
      status_expires_at = ${
        setStatus ? sql`EXCLUDED.status_expires_at` : sql`chat_profile_details.status_expires_at`
      },
      job_title = ${setTitle ? sql`EXCLUDED.job_title` : sql`chat_profile_details.job_title`},
      updated_at = NOW()
    RETURNING user_id`.execute(db);
  return rows.length > 0;
}
