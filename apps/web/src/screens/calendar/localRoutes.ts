// The calendar routes of the contract by the names this screen uses, and the shapes of their answers.
import { route } from '@plimail/client';
import {
  ImportItem,
  ImportReport,
  type MessageInvitation,
  PublicLink,
  type RecurrenceSupport,
  SeriesException,
  Share,
  SharedWithMe,
  SharePermission,
  WireRule,
} from '@plimail/contract';
import type { z } from 'zod';

export const Permission = SharePermission;
export const WireRuleT = WireRule;
export { ImportItem, ImportReport, PublicLink, SeriesException, Share, SharedWithMe };

export const calRoutes = {
  messageInvitation: route('calendar.getMessageInvitation'),
  addInvitation: route('calendar.addInvitation'),
  createCalendar: route('calendar.createCalendar'),
  deleteCalendar: route('calendar.deleteCalendar'),
};

export const shRoutes = {
  list: route('calendar.listShares'),
  add: route('calendar.addShare'),
  update: route('calendar.updateShare'),
  remove: route('calendar.removeShare'),
  createLink: route('calendar.createPublicLink'),
  revokeLink: route('calendar.revokePublicLink'),
  sharedWithMe: route('calendar.listSharedWithMe'),
  answer: route('calendar.answerShare'),
  leave: route('calendar.leaveShare'),
  targets: route('calendar.shareTargets'),
};

export const recRoutes = {
  support: route('calendar.recurrenceSupport'),
  get: route('calendar.getEventRecurrence'),
  set: route('calendar.setEventRecurrence'),
};

export const icsRoute = {
  import: route('calendar.importIcs'),
  export: route('calendar.exportIcs'),
};

export type ShareT = z.output<typeof Share>;
export type PublicLinkT = z.output<typeof PublicLink>;
export type SharedWithMeT = z.output<typeof SharedWithMe>;
export type MessageInvitationT = z.output<typeof MessageInvitation>;
export type SeriesExceptionT = z.output<typeof SeriesException>;
export type SupportT = z.output<typeof RecurrenceSupport>;
export type ImportReportT = z.output<typeof ImportReport>;
