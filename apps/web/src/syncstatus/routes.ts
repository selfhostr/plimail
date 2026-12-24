// The routes of the sync status page and of the notification centre, by the names they use here.
import { route } from '@plimail/client';
import type { ServerNotification, SyncAccountStatus, SyncFolderStatus } from '@plimail/contract';
import type { z } from 'zod';

export const syncStatusRoute = route('sync.status');
export const noticesRoute = route('notifications.list');
export const markNoticesReadRoute = route('notifications.markRead');
export const clearNoticesRoute = route('notifications.clear');

export type AccountSyncStatus = z.infer<typeof SyncAccountStatus>;
export type FolderSyncStatus = z.infer<typeof SyncFolderStatus>;
export type ServerNotice = z.infer<typeof ServerNotification>;
