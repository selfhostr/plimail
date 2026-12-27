// The code the first screen does not need, each in its own chunk: the screens other than mail, their left
// columns, and the parts of mail that only some messages or the first run show. `lazyRouteComponent` renders
// at once a component already loaded, and otherwise suspends until it is. The routes load what they show
// before rendering (`loader`), and `preloadLazy` fetches all of it once the app is idle, so that no screen
// waits on its code after the first seconds.
import { lazyRouteComponent } from '@tanstack/react-router';
import { PlainLeaveDialog, PlainSignOutWaiting } from './SignOutPlain.tsx';
import { surely } from './surely.tsx';

// The sign-in pages: a signed-in user's first load does not need them.
export const LoginPage = lazyRouteComponent(() => import('../screens/auth/LoginPage.tsx'), 'LoginPage');
export const RegisterPage = lazyRouteComponent(
  () => import('../screens/auth/RegisterPage.tsx'),
  'RegisterPage',
);
export const ForgotPage = lazyRouteComponent(() => import('../screens/auth/RecoveryPages.tsx'), 'ForgotPage');
export const ResetPage = lazyRouteComponent(() => import('../screens/auth/RecoveryPages.tsx'), 'ResetPage');
/** Never missing, whatever becomes of their files (surely.tsx). */
export const SignOutWaiting = surely(
  () => import('../screens/auth/SignOutWaiting.tsx').then((m) => m.SignOutWaiting),
  PlainSignOutWaiting,
);
export const RestoreScreen = lazyRouteComponent(() => import('../admin/RestoreScreen.tsx'), 'RestoreScreen');
export const LockScreen = lazyRouteComponent(() => import('../screens/auth/LockScreen.tsx'), 'LockScreen');
export const LeaveDialog = surely(
  () => import('../screens/auth/LeaveDialog.tsx').then((m) => m.LeaveDialog),
  PlainLeaveDialog,
);
export const CalendarScreen = lazyRouteComponent(
  () => import('../screens/calendar/Calendar.tsx'),
  'CalendarScreen',
);
export const CalendarNav = lazyRouteComponent(
  () => import('../screens/calendar/CalendarNav.tsx'),
  'CalendarNav',
);
// The open mail's pane: with the list's frame at first (ReadingPaneShell), its code the moment the page is idle.
export const ReadingPane = lazyRouteComponent(() => import('../screens/mail/ReadingPane.tsx'), 'ReadingPane');
export const ContactsPage = lazyRouteComponent(
  () => import('../screens/contacts/ContactsPage.tsx'),
  'ContactsPage',
);
export const ContactsNav = lazyRouteComponent(
  () => import('../screens/contacts/ContactsNav.tsx'),
  'ContactsNav',
);
export const ChatPage = lazyRouteComponent(() => import('../screens/chat/ChatPage.tsx'), 'ChatPage');
export const CallDock = lazyRouteComponent(() => import('../rooms/CallDock.tsx'), 'CallDock');
export const ChatNav = lazyRouteComponent(() => import('../screens/chat/ChatNav.tsx'), 'ChatNav');
export const SettingsPage = lazyRouteComponent(() => import('../settings/SettingsPage.tsx'), 'SettingsPage');
export const AdminPage = lazyRouteComponent(() => import('../admin/AdminPage.tsx'), 'AdminPage');
export const StatusPage = lazyRouteComponent(() => import('../syncstatus/StatusPage.tsx'), 'StatusPage');
export const HelpPage = lazyRouteComponent(() => import('../pages/HelpPage.tsx'), 'HelpPage');
export const NewslettersScreen = lazyRouteComponent(
  () => import('../screens/newsletters/NewslettersScreen.tsx'),
  'NewslettersScreen',
);
export const ScheduledScreen = lazyRouteComponent(
  () => import('../screens/mail/ScheduledScreen.tsx'),
  'ScheduledScreen',
);
export const AttachmentsScreen = lazyRouteComponent(
  () => import('../screens/mail/actions/AttachmentsScreen.tsx'),
  'AttachmentsScreen',
);
// The one offer of the Promotions folder, above the inbox once the list is drawn.
export const PromotionsOffer = lazyRouteComponent(
  () => import('../screens/promotions/Offer.tsx'),
  'PromotionsOffer',
);
export const InvitationCard = lazyRouteComponent(
  () => import('../screens/calendar/InvitationCard.tsx'),
  'InvitationCard',
);
export const OAuthResultNotice = lazyRouteComponent(
  () => import('../settings/accounts/oauth.tsx'),
  'OAuthResultNotice',
);
export const PgpHost = lazyRouteComponent(() => import('../pgp/PgpReader.tsx'), 'PgpHost');
export const AssistantDock = lazyRouteComponent(
  () => import('../screens/ai/AssistantDock.tsx'),
  'AssistantDock',
);
export const ReadAssistantHost = lazyRouteComponent(
  () => import('../screens/ai/ReadAssistant.tsx'),
  'ReadAssistantHost',
);
// The files at the foot of a mail and the seal of their analysis: only a mail with files shows them.
export const AttachmentBlock = lazyRouteComponent(
  () => import('../screens/mail/attachments/AttachmentBlock.tsx'),
  'AttachmentBlock',
);
export const ScanBadge = lazyRouteComponent(
  () => import('../screens/mail/safety/ScanBadge.tsx'),
  'ScanBadge',
);
export const IcsAttachmentButton = lazyRouteComponent(
  () => import('../screens/calendar/IcsAttachment.tsx'),
  'IcsAttachmentButton',
);
// Opened from a mail, never with the first screen: the Ctrl F bar and the raw headers.
export const FindBar = lazyRouteComponent(() => import('../screens/mail/FindBar.tsx'), 'FindBar');
export const OriginalDialog = lazyRouteComponent(
  () => import('../screens/mail/Original.tsx'),
  'OriginalDialog',
);
export const AddAccountFlow = lazyRouteComponent(
  () => import('../onboarding/AddAccountFlow.tsx'),
  'AddAccountFlow',
);

export const CommandPalette = lazyRouteComponent(
  () => import('../palette/CommandPalette.tsx'),
  'CommandPalette',
);
export const ShortcutsHelp = lazyRouteComponent(() => import('../help/ShortcutsHelp.tsx'), 'ShortcutsHelp');

export const TasksProposal = lazyRouteComponent(() => import('../screens/ai/Proposals.tsx'), 'TasksProposal');
export const EventProposal = lazyRouteComponent(() => import('../screens/ai/Proposals.tsx'), 'EventProposal');

// Écrire is in the preload too: a tab opened before a deploy then still has it, though the server no longer
// serves the chunk its build names. A chunk that is gone when first needed reloads the page once.
export const ComposeWindow = lazyRouteComponent(
  () => import('../screens/compose/ComposeWindow.tsx'),
  'ComposeWindow',
);
export const ComposePopup = lazyRouteComponent(
  () => import('../screens/compose/ComposePopup.tsx'),
  'ComposePopup',
);

// A module the first screen reaches only on an event: the agenda's reminder notification.
export const reminderNotify = () => import('../screens/calendar/reminderNotify.ts');
/** What the browser's push of the user who signs out must forget. */
export const leavePush = () => import('../settings/notifications/leavePush.ts');
/** The notifications of a browser whose Web Push does not work, and what looks after its subscription. */
export const desktopPush = () => import('./desktopPush.ts');

export const ReminderToasts = lazyRouteComponent(
  () => import('../screens/calendar/ReminderToasts.tsx'),
  'ReminderToasts',
);

// The dialogs and print sheets of the extra mail actions share one chunk. A plain `React.lazy` there crashed the
// screen with "Failed to fetch dynamically imported module" in a tab opened before a deploy: these reload once.
export const RuleDialog = lazyRouteComponent(
  () => import('../screens/mail/actions/ExtraDialogs.tsx'),
  'RuleDialog',
);
export const SourceDialog = lazyRouteComponent(
  () => import('../screens/mail/actions/ExtraDialogs.tsx'),
  'SourceDialog',
);
export const ThreadPrintSheet = lazyRouteComponent(
  () => import('../screens/mail/actions/ExtraDialogs.tsx'),
  'ThreadPrintSheet',
);
export const PrintSheet = lazyRouteComponent(
  () => import('../screens/mail/actions/ExtraDialogs.tsx'),
  'PrintSheet',
);

// The windows and menus of the mail list that an action opens (screens/mail/later.tsx): one chunk.
const windows = () => import('../screens/mail/windows.ts');
export const ConfirmDialog = lazyRouteComponent(windows, 'ConfirmDialog');
export const NameDialog = lazyRouteComponent(windows, 'NameDialog');
export const MovePopover = lazyRouteComponent(windows, 'MovePopover');
export const FolderMovePopover = lazyRouteComponent(windows, 'FolderMovePopover');
export const LabelPopover = lazyRouteComponent(windows, 'LabelPopover');
export const ContextMenu = lazyRouteComponent(windows, 'ContextMenu');
export const WhatsNewWindow = lazyRouteComponent(
  () => import('../pages/WhatsNewWindow.tsx'),
  'WhatsNewWindow',
);

/**
 * They come with the reading pane, all of them: one file, but each has to be told, and one that is not yet leaves whoever
 * types without a field to type in.
 */
export const mailWindows = [
  ConfirmDialog,
  NameDialog,
  MovePopover,
  FolderMovePopover,
  LabelPopover,
  ContextMenu,
];

type Lazy = { preload?: () => Promise<unknown> | undefined };

const all: Lazy[] = [
  ReadingPane,
  ...mailWindows,
  WhatsNewWindow,
  { preload: () => reminderNotify().then(() => undefined) },
  LockScreen,
  SignOutWaiting,
  RestoreScreen,
  LeaveDialog,
  ComposeWindow,
  SourceDialog,
  ReminderToasts,
  TasksProposal,
  CommandPalette,
  ShortcutsHelp,
  CalendarScreen,
  CalendarNav,
  ContactsPage,
  ContactsNav,
  ChatPage,
  ChatNav,
  SettingsPage,
  AdminPage,
  StatusPage,
  HelpPage,
  NewslettersScreen,
  ScheduledScreen,
  AttachmentsScreen,
  InvitationCard,
  PromotionsOffer,
  LoginPage,
  RegisterPage,
  ForgotPage,
  ResetPage,
  IcsAttachmentButton,
  AttachmentBlock,
  ScanBadge,
  FindBar,
  OriginalDialog,
  ReadAssistantHost,
  AssistantDock,
  PgpHost,
  AddAccountFlow,
];

/** Loads a screen and its left column, for a route's `loader`. */
export function load(...parts: Lazy[]): Promise<unknown> {
  return Promise.all(parts.map((p) => p.preload?.()));
}

/** The files a sign-out may need, asked for as the menu that offers it opens. */
export function preloadSignOut(): void {
  void load(LeaveDialog, SignOutWaiting, LoginPage);
  void leavePush().catch(() => undefined);
}

/** Fetches every chunk above, once the first screen is up. */
export function preloadLazy(): Promise<unknown> {
  return load(...all);
}
