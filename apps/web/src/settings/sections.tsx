// The sections of the settings and the icons the mockups draw for them. The page names Agenda and Contacts
// apart; the panel groups them.
import { IconSettings } from '@plimail/ui';
import type { ReactNode } from 'react';
import { t } from '../strings.ts';

export type SectionId =
  | 'general'
  | 'accounts'
  | 'signatures'
  | 'rules'
  | 'notifications'
  | 'calendar'
  | 'contacts'
  | 'security'
  | 'ai'
  | 'advanced';

export const sectionIds: readonly SectionId[] = [
  'general',
  'accounts',
  'signatures',
  'rules',
  'notifications',
  'calendar',
  'contacts',
  'security',
  'ai',
  'advanced',
];

export function isSectionId(value: string): value is SectionId {
  return (sectionIds as readonly string[]).includes(value);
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
  accounts: 'M3 7h18v12H3zM3 7l9 6 9-6',
  signatures: 'M4 20c4-1 6-9 9-9 2 0 1 4 3 4s3-2 4-3M4 20h16',
  rules: 'M4 5h16l-6 8v6l-4-2v-4z',
  notifications: 'M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8M10 20a2 2 0 0 0 4 0',
  calendar: 'M3 5h18v16H3zM3 10h18M8 3v4M16 3v4',
  contacts: 'M12 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1.5-4 4.5-6 8-6s6.5 2 8 6',
  security: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  ai: 'M12 3l1.8 4.7L18 9.5l-4.2 1.8L12 16l-1.8-4.7L6 9.5l4.2-1.8zM19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
  advanced: 'M8 9l-4 3 4 3M16 9l4 3-4 3M14 5l-4 14',
} as const;

/** The panel's icon for Général is a sun-like cog, not the gear of the page. */
export const panelGeneralIcon = (
  <Icon d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1">
    <circle cx="12" cy="12" r="3" />
  </Icon>
);

export function sectionIcon(id: SectionId): ReactNode {
  return id === 'general' ? <IconSettings /> : <Icon d={paths[id]} />;
}

export function sectionName(id: SectionId): string {
  return t.sections[id];
}

/** The panel lists eight sections after Général: Agenda and Contacts are one there. */
export type PanelSection = { id: Exclude<SectionId, 'general' | 'contacts'>; name: string; icon: string };

export const panelSections: readonly PanelSection[] = [
  { id: 'accounts', name: t.sections.accounts, icon: paths.accounts },
  { id: 'signatures', name: t.sections.signatures, icon: paths.signatures },
  { id: 'rules', name: t.sections.rules, icon: paths.rules },
  { id: 'notifications', name: t.sections.notifications, icon: paths.notifications },
  { id: 'calendar', name: t.sections.calendarContacts, icon: paths.calendar },
  { id: 'security', name: t.sections.security, icon: paths.security },
  { id: 'ai', name: t.sections.ai, icon: paths.ai },
  { id: 'advanced', name: t.sections.advanced, icon: paths.advanced },
];
