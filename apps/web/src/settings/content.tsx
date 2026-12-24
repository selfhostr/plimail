// What each settings tab shows under its title: its groups, in the order they are read, laid two by two where there is
// room (kit `Groups`). Each group lives in its own folder.
import type { ComponentType } from 'react';
import { AiFields } from './AiFields.tsx';
import { AccountsSection } from './accounts/AccountsSection.tsx';
import { ListGroup, ReadingGroup } from './BehaviourPart.tsx';
import { ComposePart } from './ComposePart.tsx';
import { CalendarDisplay, Calendars, NewEvents } from './calendar/CalendarSection.tsx';
import { ContactsSection } from './contacts/ContactsSection.tsx';
import { GeneralFields } from './GeneralFields.tsx';
import { Groups } from './kit/Kit.tsx';
import { LabelsSection } from './labels/LabelsSection.tsx';
import { NotificationsSection } from './notifications/NotificationsSection.tsx';
import { AutomaticGroup } from './rules/AutomaticGroup.tsx';
import type { PartId, SectionId } from './sections.tsx';
import { SecuritySection } from './security/SecuritySection.tsx';
import { SignaturesSection } from './signatures/SignaturesSection.tsx';
import { SystemSection } from './system/SystemSection.tsx';

const Mail = () => (
  <Groups>
    <ListGroup />
    <ReadingGroup />
    <ComposePart />
    <SignaturesSection />
    <LabelsSection />
    <AutomaticGroup />
  </Groups>
);

const Calendar = () => (
  <Groups>
    <Calendars />
    <CalendarDisplay />
    <NewEvents />
    <ContactsSection />
  </Groups>
);

/** `parts`: the pages of the tab that have a name of their own, for the search of the navigation. */
export const sectionContent: Record<SectionId, { Content: ComponentType; parts?: PartId[] }> = {
  general: { Content: GeneralFields },
  accounts: { Content: AccountsSection },
  mail: { Content: Mail, parts: ['behaviour', 'signatures', 'autoreply', 'rules', 'labels'] },
  calendar: { Content: Calendar, parts: ['calendar', 'contacts'] },
  notifications: { Content: NotificationsSection },
  ai: { Content: AiFields },
  security: { Content: SecuritySection, parts: ['data'] },
  system: { Content: SystemSection, parts: ['about', 'advanced'] },
};
