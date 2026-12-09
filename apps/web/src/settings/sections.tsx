// The sections of the settings and the icons the mockup draws for them.
import { IconSettings } from '@plimail/ui';
import type { ReactNode } from 'react';
import { t } from '../strings.ts';

/** The tabs of the settings, in the order of the left column. */
export type SectionId = 'general' | 'accounts' | 'mail' | 'calendar' | 'security' | 'ai' | 'system';

export const sectionIds: readonly SectionId[] = [
  'general',
  'accounts',
  'mail',
  'calendar',
  'security',
  'ai',
  'system',
];

export function isSectionId(value: string): value is SectionId {
  return (sectionIds as readonly string[]).includes(value);
}

/** A page inside a tab: what a tab stacks under its own title, and what the older addresses point to. */
export type PartId =
  | 'behaviour'
  | 'shortcuts'
  | 'accounts'
  | 'data'
  | 'signatures'
  | 'rules'
  | 'junk'
  | 'autoreply'
  | 'notifications'
  | 'calendar'
  | 'contacts'
  | 'admin'
  | 'about'
  | 'whats-new'
  | 'advanced';

/**
 * The addresses of the pages that used to be sections of their own. All of them redirect to the tab that now
 * holds them (`/settings/rules` becomes `/settings/mail#rules`), except `about` and `whats-new`, which are
 * addresses in their own right and open the System tab on their page.
 */
export const legacySections: Record<string, { tab: SectionId; part: PartId; redirect: boolean }> = {
  signatures: { tab: 'mail', part: 'signatures', redirect: true },
  rules: { tab: 'mail', part: 'rules', redirect: true },
  junk: { tab: 'mail', part: 'junk', redirect: true },
  autoreply: { tab: 'mail', part: 'autoreply', redirect: true },
  notifications: { tab: 'mail', part: 'notifications', redirect: true },
  contacts: { tab: 'calendar', part: 'contacts', redirect: true },
  data: { tab: 'accounts', part: 'data', redirect: true },
  advanced: { tab: 'system', part: 'advanced', redirect: true },
  about: { tab: 'system', part: 'about', redirect: false },
  'whats-new': { tab: 'system', part: 'whats-new', redirect: false },
};

/** The tab an address names, and the page to bring into view in it. `null` for an address that is neither. */
export function resolveSection(value: string): { tab: SectionId; part: PartId | null } | null {
  if (isSectionId(value)) return { tab: value, part: null };
  const legacy = legacySections[value];
  return legacy ? { tab: legacy.tab, part: legacy.part } : null;
}

export function Icon({ d, children }: { d?: string; children?: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {d && <path d={d} />}
      {children}
    </svg>
  );
}

const paths = {
  accounts: 'M12 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1.5-4 4.5-6 8-6s6.5 2 8 6',
  mail: 'M3 7h18v12H3zM3 7l9 6 9-6',
  calendar: 'M3 5h18v16H3zM3 10h18M8 3v4M16 3v4',
  security: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  ai: 'M12 3l1.8 4.7L18 9.5l-4.2 1.8L12 16l-1.8-4.7L6 9.5l4.2-1.8zM19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
  system: 'M8 9l-4 3 4 3M16 9l4 3-4 3M14 5l-4 14',
} as const;

export function sectionIcon(id: SectionId): ReactNode {
  return id === 'general' ? <IconSettings /> : <Icon d={paths[id]} />;
}

export function sectionName(id: SectionId): string {
  return t.sections[id];
}
