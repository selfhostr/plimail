import * as contract from '@plimail/contract';
import { collectRoutes } from '../routes.ts';
import accounts from './accounts.ts';
import addressBooks from './address-books.ts';
import admin from './admin.ts';
import ai from './ai.ts';
import apiTokens from './api-tokens.ts';
import auth from './auth.ts';
import authQr from './auth-qr.ts';
import autoreply from './autoreply.ts';
import calendar from './calendar.ts';
import categories from './categories.ts';
import chat from './chat.ts';
import chatBots from './chat-bots.ts';
import chatDecorations from './chat-decorations.ts';
import chatPresence from './chat-presence.ts';
import chatProfile from './chat-profile.ts';
import chatRooms from './chat-rooms.ts';
import chatVoice from './chat-voice.ts';
import contactGroups from './contact-groups.ts';
import contacts from './contacts.ts';
import dav from './dav.ts';
import exportsFixtures from './exports.ts';
import labels from './labels.ts';
import mailActions from './mail-actions.ts';
import mailRead from './mail-read.ts';
import mailSend from './mail-send.ts';
import mailTransfer from './mail-transfer.ts';
import notifications from './notifications.ts';
import oauth from './oauth.ts';
import push from './push.ts';
import rules from './rules.ts';
import senderFavicons from './sender-favicons.ts';
import { withIdErrors } from './shared-errors.ts';
import sieve from './sieve.ts';
import signatures from './signatures.ts';
import sync from './sync.ts';
import system from './system.ts';
import tasks from './tasks.ts';
import type { DomainFixtures } from './types.ts';
import v11Empty from './v1-1-empty.ts';

/** One file per contract domain. A new domain: add its file here. */
const domainFiles: readonly DomainFixtures[] = [
  accounts,
  addressBooks,
  admin,
  ai,
  apiTokens,
  auth,
  authQr,
  autoreply,
  calendar,
  categories,
  chat,
  chatBots,
  chatProfile,
  chatDecorations,
  chatPresence,
  chatRooms,
  chatVoice,
  contactGroups,
  contacts,
  dav,
  exportsFixtures,
  labels,
  mailActions,
  mailRead,
  mailSend,
  mailTransfer,
  notifications,
  oauth,
  push,
  rules,
  sieve,
  senderFavicons,
  signatures,
  sync,
  system,
  tasks,
  v11Empty,
];

/** The domain files, plus the id error cases of `shared-errors.ts`. */
export const fixtureFiles: readonly DomainFixtures[] = withIdErrors(
  domainFiles,
  collectRoutes(contract as Record<string, unknown>).flatMap((d) => d.routes),
);
