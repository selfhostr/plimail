// What each settings tab shows under its title: one page, or several stacked under their own titles. Each page
// lives in its own folder.
import type { ComponentType } from 'react';
import { AiFields } from './AiFields.tsx';
import { AccountsSection } from './accounts/AccountsSection.tsx';
import { AdvancedSection } from './advanced/AdvancedSection.tsx';
import { AutoreplySection } from './autoreply/AutoreplySection.tsx';
import { BehaviourPart } from './BehaviourPart.tsx';
import { ComposePart } from './ComposePart.tsx';
import { CalendarSection } from './calendar/CalendarSection.tsx';
import { ContactsSection } from './contacts/ContactsSection.tsx';
import { DataSection } from './data/DataSection.tsx';
import { GeneralFields } from './GeneralFields.tsx';
import { LabelsSection } from './labels/LabelsSection.tsx';
import { NotificationsSection } from './notifications/NotificationsSection.tsx';
import { RulesSection } from './rules/RulesSection.tsx';
import { ShortcutsPart } from './ShortcutsPart.tsx';
import type { PartId, SectionId } from './sections.tsx';
import { SecuritySection } from './security/SecuritySection.tsx';
import { SignaturesSection } from './signatures/SignaturesSection.tsx';
import { AboutPart } from './system/AboutPart.tsx';
import { AdminPart } from './system/AdminPart.tsx';
import { WhatsNewPart } from './system/WhatsNewPart.tsx';

export type Part = { id: PartId; Content: ComponentType };

/** A tab with one page shows it directly; a tab with several gives each its title and its address. */
export const sectionContent: Record<SectionId, ComponentType | Part[]> = {
  general: GeneralFields,
  accounts: [
    { id: 'accounts', Content: AccountsSection },
    { id: 'data', Content: DataSection },
  ],
  mail: [
    { id: 'behaviour', Content: BehaviourPart },
    { id: 'compose', Content: ComposePart },
    { id: 'shortcuts', Content: ShortcutsPart },
    { id: 'rules', Content: RulesSection },
    { id: 'autoreply', Content: AutoreplySection },
    { id: 'signatures', Content: SignaturesSection },
    { id: 'labels', Content: LabelsSection },
    { id: 'notifications', Content: NotificationsSection },
  ],
  calendar: [
    { id: 'calendar', Content: CalendarSection },
    { id: 'contacts', Content: ContactsSection },
  ],
  security: SecuritySection,
  ai: AiFields,
  system: [
    { id: 'admin', Content: AdminPart },
    { id: 'about', Content: AboutPart },
    { id: 'whats-new', Content: WhatsNewPart },
    { id: 'advanced', Content: AdvancedSection },
  ],
};
