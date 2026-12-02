import accounts from './accounts.ts';
import addressBooks from './address-books.ts';
import admin from './admin.ts';
import auth from './auth.ts';
import calendar from './calendar.ts';
import contacts from './contacts.ts';
import dav from './dav.ts';
import mailActions from './mail-actions.ts';
import mailRead from './mail-read.ts';
import mailSend from './mail-send.ts';
import rules from './rules.ts';
import senderFavicons from './sender-favicons.ts';
import sieve from './sieve.ts';
import signatures from './signatures.ts';
import sync from './sync.ts';
import tasks from './tasks.ts';
import type { DomainFixtures } from './types.ts';
import v11Empty from './v1-1-empty.ts';

/** One file per contract domain. A new domain: add its file here. */
export const fixtureFiles: readonly DomainFixtures[] = [
  accounts,
  addressBooks,
  admin,
  auth,
  calendar,
  contacts,
  dav,
  mailActions,
  mailRead,
  mailSend,
  rules,
  sieve,
  senderFavicons,
  signatures,
  sync,
  tasks,
  v11Empty,
];
