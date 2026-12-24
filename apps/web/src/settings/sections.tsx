// The sections of the settings and the icons the mockup draws for them.
import type { ReactNode } from 'react';
import { t } from '../strings.ts';

/** The tabs of the settings, in the order of the left column: those that go together, together. */
export const sectionGroups = [
  ['general', 'accounts'],
  ['mail', 'calendar'],
  ['notifications', 'ai'],
  ['security', 'system'],
] as const;

export type SectionId = (typeof sectionGroups)[number][number];

export const sectionIds: readonly SectionId[] = sectionGroups.flat();

export function isSectionId(value: string): value is SectionId {
  return (sectionIds as readonly string[]).includes(value);
}

/** A page inside a tab: what a tab stacks under its own title, and what the older addresses point to. */
export type PartId =
  | 'behaviour'
  | 'compose'
  | 'accounts'
  | 'data'
  | 'signatures'
  | 'labels'
  | 'rules'
  | 'autoreply'
  | 'calendar'
  | 'contacts'
  | 'about'
  | 'advanced';

/**
 * The addresses of the pages that used to be sections of their own. All of them redirect to the tab that now
 * holds them (`/settings/rules` becomes `/settings/mail#rules`), except `about`, which is
 * addresses in their own right and open the System tab on their page.
 */
export const legacySections: Record<string, { tab: SectionId; part: PartId; redirect: boolean }> = {
  signatures: { tab: 'mail', part: 'signatures', redirect: true },
  rules: { tab: 'mail', part: 'rules', redirect: true },
  autoreply: { tab: 'mail', part: 'autoreply', redirect: true },
  contacts: { tab: 'calendar', part: 'contacts', redirect: true },
  data: { tab: 'security', part: 'data', redirect: true },
  advanced: { tab: 'system', part: 'advanced', redirect: true },
  about: { tab: 'system', part: 'about', redirect: false },
};

/** The group an address brings into view: the automatic reply is a row of the one that sorts the mail. */
export const partAnchor = (part: PartId): PartId => (part === 'autoreply' ? 'rules' : part);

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

const paths: Record<SectionId, string> = {
  general:
    'M4 7h10M18 7h2M4 17h2M10 17h10M16 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  accounts: 'M12 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1.5-4 4.5-6 8-6s6.5 2 8 6',
  mail: 'M3 6h18v13H3zM3 7l9 6 9-6',
  calendar: 'M4 5h16v15H4zM4 10h16M8 3v4M16 3v4',
  notifications: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4',
  ai: 'M12 3l1.8 4.7L18 9.5l-4.2 1.8L12 16l-1.8-4.7L6 9.5l4.2-1.8zM19 16v4M17 18h4',
  security: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  system: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.7M12 17v.1',
};

export function sectionIcon(id: SectionId): ReactNode {
  return <Icon d={paths[id]} />;
}

export function sectionName(id: SectionId): string {
  return t.sections[id];
}
