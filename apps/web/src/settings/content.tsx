// What each settings section shows under its title. Each section lives in its own folder.
import type { ComponentType } from 'react';
import { AccountsSection } from './accounts/AccountsSection.tsx';
import { AdvancedSection } from './advanced/AdvancedSection.tsx';
import { CalendarSection } from './calendar/CalendarSection.tsx';
import { ContactsSection } from './contacts/ContactsSection.tsx';
import { GeneralFields } from './GeneralFields.tsx';
import { NotificationsSection } from './notifications/NotificationsSection.tsx';
import { RulesSection } from './rules/RulesSection.tsx';
import type { SectionId } from './sections.tsx';
import { SecuritySection } from './security/SecuritySection.tsx';
import { SignaturesSection } from './signatures/SignaturesSection.tsx';

/** Assistant IA stays empty here: another change fills it. */
export const sectionContent: Record<SectionId, ComponentType | null> = {
  general: () => <GeneralFields variant="page" />,
  accounts: AccountsSection,
  signatures: SignaturesSection,
  rules: RulesSection,
  notifications: NotificationsSection,
  calendar: CalendarSection,
  contacts: ContactsSection,
  security: SecuritySection,
  ai: null,
  advanced: AdvancedSection,
};
