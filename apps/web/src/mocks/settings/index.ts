// The mock server of the settings sections, one file per section.
import { accountsHandlers, resetAccountsMocks } from './accounts.ts';
import { advancedHandlers, resetAdvancedMocks } from './advanced.ts';
import { autoreplyHandlers, resetAutoreplyMocks } from './autoreply.ts';
import { calendarHandlers, resetCalendarMocks } from './calendar.ts';
import { contactsHandlers, resetContactsMocks } from './contacts.ts';
import { dataHandlers, resetDataMocks } from './data.ts';
import { junkHandlers, resetJunkMocks } from './junk.ts';
import { notificationsHandlers, resetNotificationsMocks } from './notifications.ts';
import { pgpHandlers, resetPgpMocks } from './pgp.ts';
import { resetRulesMocks, rulesHandlers } from './rules.ts';
import { resetSecurityMocks, securityHandlers } from './security.ts';
import { resetSignaturesMocks, signaturesHandlers } from './signatures.ts';

export const settingsHandlers = [
  ...accountsHandlers,
  ...signaturesHandlers,
  ...rulesHandlers,
  ...autoreplyHandlers,
  ...junkHandlers,
  ...notificationsHandlers,
  ...calendarHandlers,
  ...contactsHandlers,
  ...securityHandlers,
  ...pgpHandlers,
  ...advancedHandlers,
  ...dataHandlers,
];

export function resetSettingsMocks() {
  resetAccountsMocks();
  resetSignaturesMocks();
  resetRulesMocks();
  resetAutoreplyMocks();
  resetJunkMocks();
  resetNotificationsMocks();
  resetCalendarMocks();
  resetContactsMocks();
  resetSecurityMocks();
  resetPgpMocks();
  resetAdvancedMocks();
  resetDataMocks();
}
