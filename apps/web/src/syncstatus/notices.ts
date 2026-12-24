// What the notification centre lists, from the routes that already say it (account errors, scheduled sends
// that need attention, a new version) and from the server's own feed (rules, AI quota). Pure.
//
// The derived items are current conditions, not a history: an account error is listed while the error
// lasts, with an id made of what it says, so the same error cleared from the list stays cleared, and a
// different one comes back. Their read and cleared state lives in the browser (`noticeState.ts`); the
// server's items carry their own.
import type { Account } from '../app/api.ts';
import { causeOf } from './health.ts';
import type { ServerNotice } from './routes.ts';
import { ts } from './strings.ts';

export type NoticeLevel = 'error' | 'warn' | 'info';

export type Notice = {
  id: string;
  level: NoticeLevel;
  /** The server's kind, for the icon; local conditions have none. */
  kind?: ServerNotice['kind'];
  title: string;
  detail: string | null;
  /** When it happened; null for a condition that is still true now. */
  at: string | null;
  href: string | null;
  external: boolean;
  read: boolean;
  origin: 'local' | 'server';
};

export type ScheduledLike = {
  id: string;
  status: string;
  version: number;
  dueAt: string;
  failureDetail: string | null;
  summary: { subject: string } | null;
};

export type UpdateLike = { current: string; latest: string | null; url?: string; updateAvailable: boolean };

export type LocalState = { read: readonly string[]; cleared: readonly string[] };

export type NoticeSources = {
  accounts: readonly Pick<
    Account,
    'id' | 'name' | 'enabled' | 'sync_error' | 'sync_error_code' | 'oauth_provider'
  >[];
  scheduled: readonly ScheduledLike[];
  update: UpdateLike | null;
  server: readonly ServerNotice[];
  local: LocalState;
};

function localNotices(src: NoticeSources): Omit<Notice, 'read' | 'origin'>[] {
  const out: Omit<Notice, 'read' | 'origin'>[] = [];
  for (const a of src.accounts) {
    if (a.enabled === false || a.sync_error === null) continue;
    const cause = causeOf(a.sync_error_code);
    out.push({
      id: `account:${a.id}:${a.sync_error_code ?? ''}:${a.sync_error}`,
      level: 'error',
      title: ts.notices.accountError(a.name, cause.title),
      detail: cause.hint,
      at: null,
      href: `/status?account=${encodeURIComponent(a.id)}`,
      external: false,
    });
  }
  for (const m of src.scheduled) {
    if (m.status !== 'failed' && m.status !== 'uncertain') continue;
    const subject = m.summary?.subject || ts.notices.noSubject;
    const failed = m.status === 'failed';
    out.push({
      id: `scheduled:${m.id}:${m.version}:${m.status}`,
      level: failed ? 'error' : 'warn',
      title: failed ? ts.notices.scheduledFailed : ts.notices.scheduledUncertain,
      detail: failed
        ? [subject, m.failureDetail].filter(Boolean).join(' · ')
        : `${subject} · ${ts.notices.scheduledUncertainHint}`,
      at: m.dueAt,
      href: null,
      external: false,
    });
  }
  const u = src.update;
  if (u?.updateAvailable && u.latest) {
    out.push({
      id: `update:${u.latest}`,
      level: 'info',
      title: ts.notices.update(u.latest),
      detail: ts.notices.updateHint(u.current),
      at: null,
      href: u.url ?? null,
      external: true,
    });
  }
  return out;
}

function serverNotice(n: ServerNotice): Notice {
  const base = {
    id: `server:${n.id}`,
    kind: n.kind,
    at: n.at,
    external: false,
    read: n.read,
    origin: 'server',
  } as const;
  if (n.kind === 'new_sign_in') {
    // The server words the title in English; the detail (browser, system, address) is data.
    return {
      ...base,
      level: 'info',
      title: ts.notices.newSignIn,
      detail: n.detail,
      href: '/settings/security',
    };
  }
  if (n.kind === 'security') {
    return {
      ...base,
      level: 'warn',
      // Worded by its `ref`; an unknown one keeps the server's own words.
      title: ts.notices.security[n.ref ?? ''] ?? n.title,
      detail: n.ref === 'still_acting' ? null : n.detail,
      href: '/settings/security',
    };
  }
  if (n.kind === 'calendar_share') {
    // The calendar's name and the address it is shared with, in one line; `ref` starts with what happened.
    const said = n.ref?.startsWith('ask:') ? ts.notices.shareAsk : ts.notices.shareMoved;
    return { ...base, level: 'info', title: said(n.title, n.detail ?? ''), detail: null, href: '/calendar' };
  }
  if (n.kind === 'rule_failed') {
    return {
      ...base,
      level: 'error',
      title: ts.notices.ruleFailed(n.title),
      detail: n.detail,
      href: '/settings/rules',
    };
  }
  const said = [n.title, n.detail].filter(Boolean).join(' · ');
  if (n.kind === 'ai_quota') {
    return { ...base, level: 'warn', title: ts.notices.aiQuota, detail: said, href: '/settings/ai' };
  }
  // A kind a later server added, in a tab older than it: said plainly, with the server's words and no link.
  return { ...base, level: 'info', title: ts.notices.unknown, detail: said || null, href: null };
}

/** Current conditions first (they are still true), then the rest newest first. */
export function buildNotices(src: NoticeSources): Notice[] {
  const cleared = new Set(src.local.cleared);
  const read = new Set(src.local.read);
  const local: Notice[] = localNotices(src)
    .filter((n) => !cleared.has(n.id))
    .map((n) => ({ ...n, read: read.has(n.id), origin: 'local' }));
  const all = [...local, ...src.server.map(serverNotice)];
  return all.sort((a, b) => {
    if (a.at === null || b.at === null) return a.at === b.at ? 0 : a.at === null ? -1 : 1;
    return b.at.localeCompare(a.at);
  });
}

export function unreadCount(notices: readonly Notice[]): number {
  return notices.filter((n) => !n.read).length;
}

/** The local state after marking these notices read or clearing them. Bounded: old ids fall off. */
export function withLocal(
  state: LocalState,
  change: { read?: readonly string[]; cleared?: readonly string[] },
  limit = 200,
): LocalState {
  const merge = (old: readonly string[], add: readonly string[] = []) =>
    [...new Set([...old, ...add])].slice(-limit);
  return { read: merge(state.read, change.read), cleared: merge(state.cleared, change.cleared) };
}
