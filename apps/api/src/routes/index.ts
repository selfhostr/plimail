// One module per domain (`routes/<domain>.ts`), each registering the routes of its contract with
// `api.route(contract, handler)`. Keep this list sorted so parallel branches add lines, not conflicts.
import { MailRuntime } from '../mail/context.ts';
import type { RouteModule } from '../route.ts';
import { registerAccountDeletionRoutes } from './accountDeletion.ts';
import { registerAccountRoutes } from './accounts.ts';
import { registerAddressBookRoutes } from './addressBooks.ts';
import { registerAdminAccountRoutes } from './adminAccounts.ts';
import { registerAdminBackupRoutes } from './adminBackup.ts';
import { registerAdminSettingsRoutes } from './adminSettings.ts';
import { registerAdminUserRoutes } from './adminUsers.ts';
import { registerAiRoutes } from './ai.ts';
import { registerAiAdminRoutes } from './aiAdmin.ts';
import { registerApiTokenRoutes } from './apiTokens.ts';
import { registerAuthRoutes } from './auth.ts';
import { registerAuthDeviceRoutes } from './authDevices.ts';
import { registerAuthQrRoutes } from './authQr.ts';
import { registerAuthSessionRoutes } from './authSessions.ts';
import { registerAutoreplyRoutes } from './autoreply.ts';
import { registerBotApiRoutes } from './botApi.ts';
import { registerCalendarRoutes } from './calendar.ts';
import { registerCalendarIcsRoutes } from './calendarIcs.ts';
import { registerCalendarRecurrenceRoutes } from './calendarRecurrence.ts';
import { registerCalendarShareRoutes } from './calendarShares.ts';
import { registerCalendarSubscriptionRoutes } from './calendarSubscriptions.ts';
import { CategoryTasks, categoryRoutes } from './categories.ts';
import { registerChatRoutes } from './chat.ts';
import { registerChatAdminRoutes } from './chatAdmin.ts';
import { registerChatBotRoutes } from './chatBots.ts';
import { registerChatDecorationRoutes } from './chatDecorations.ts';
import { registerChatPresenceRoutes } from './chatPresence.ts';
import { registerChatProfileRoutes } from './chatProfile.ts';
import { registerChatRoomRoutes } from './chatRooms.ts';
import { registerChatThumbnailRoutes } from './chatThumbnail.ts';
import { registerChatV2Routes } from './chatV2.ts';
import { registerContactGroupRoutes } from './contactGroups.ts';
import { registerContactsRoutes } from './contacts.ts';
import { registerDavDiscoveryRoutes } from './davDiscovery.ts';
import { registerDiagnosticsRoutes } from './diagnostics.ts';
import { ExportBuilds, exportRoutes } from './exports.ts';
import { registerLabelRoutes } from './labels.ts';
import { mailRoutes } from './mail.ts';
import { registerMailSendRoutes } from './mail-send.ts';
import { registerMailAttachmentRoutes } from './mailAttachments.ts';
import { registerMailTransferRoutes } from './mailTransfer.ts';
import { registerNotificationRoutes } from './notifications.ts';
import { registerOAuthRoutes } from './oauth.ts';
import { registerOidcRoutes } from './oidc.ts';
import { registerPasskeyRoutes } from './passkeys.ts';
import { registerPgpRoutes } from './pgp.ts';
import { registerPromotionRoutes } from './promotions.ts';
import { registerPushRoutes } from './push.ts';
import { registerRulesRoutes } from './rules.ts';
import { senderFaviconRoutes } from './senderFavicons.ts';
import { registerSieveRoutes } from './sieve.ts';
import { registerSignatureRoutes } from './signatures.ts';
import { registerSyncRoutes } from './sync.ts';
import { registerSyncChangeRoutes } from './syncChanges.ts';
import { registerSyncNowRoutes } from './syncNow.ts';
import { registerSystemRoutes } from './system.ts';
import { registerTaskRoutes } from './tasks.ts';
import { registerTotpRoutes } from './totp.ts';
import { registerV11EmptyRoutes } from './v11Empty.ts';

/** The mail routes' guards and background work; main.ts drains it at shutdown before the pool closes. */
export const mailRuntime = new MailRuntime();

/** The category routes' background work (list fetches, Recategorize); main.ts drains it at shutdown. */
export const categoryTasks = new CategoryTasks();

/** The "export everything" archive builds; main.ts closes it at shutdown before the pool closes. */
export const exportBuilds = new ExportBuilds();

export const routeModules: RouteModule[] = [
  registerAccountDeletionRoutes,
  registerAccountRoutes,
  registerAddressBookRoutes,
  registerCalendarRoutes,
  registerCalendarIcsRoutes,
  registerCalendarShareRoutes,
  registerCalendarRecurrenceRoutes,
  registerCalendarSubscriptionRoutes,
  categoryRoutes(categoryTasks),
  registerChatRoutes,
  registerChatV2Routes,
  registerChatThumbnailRoutes,
  registerChatAdminRoutes,
  registerChatProfileRoutes,
  registerChatDecorationRoutes,
  registerChatPresenceRoutes,
  registerChatRoomRoutes,
  registerChatBotRoutes,
  registerBotApiRoutes,
  registerContactGroupRoutes,
  registerContactsRoutes,
  registerDavDiscoveryRoutes,
  registerDiagnosticsRoutes,
  exportRoutes(exportBuilds),
  registerLabelRoutes,
  mailRoutes(mailRuntime),
  registerMailAttachmentRoutes,
  registerMailSendRoutes,
  registerMailTransferRoutes,
  registerAdminSettingsRoutes,
  registerAdminBackupRoutes,
  registerAdminAccountRoutes,
  registerAdminUserRoutes,
  registerAiRoutes,
  registerAiAdminRoutes,
  registerApiTokenRoutes,
  registerAuthRoutes,
  registerAuthDeviceRoutes,
  registerAuthQrRoutes,
  registerAuthSessionRoutes,
  registerAutoreplyRoutes,
  registerNotificationRoutes,
  registerOAuthRoutes,
  registerOidcRoutes,
  registerPasskeyRoutes,
  registerPgpRoutes,
  registerPromotionRoutes(mailRuntime),
  registerPushRoutes,
  registerRulesRoutes,
  registerSieveRoutes,
  senderFaviconRoutes(),
  registerSignatureRoutes,
  registerSyncRoutes,
  (api) => registerSyncNowRoutes(api),
  registerSyncChangeRoutes,
  registerSystemRoutes,
  registerTaskRoutes,
  registerTotpRoutes,
  registerV11EmptyRoutes,
];
