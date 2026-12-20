import type { Detail } from './cache.ts';
import type { Entry } from './items.ts';

/** What a message of the reading pane shows: the open one (`mail.getMessage`) or another of its thread. */
export type Shown = Pick<
  Detail,
  | 'id'
  | 'subject'
  | 'from_name'
  | 'from_email'
  | 'to_addresses'
  | 'cc_addresses'
  | 'date'
  | 'snippet'
  | 'is_read'
  | 'is_starred'
  | 'is_answered'
  | 'is_replied_all'
  | 'is_forwarded'
  | 'account_id'
  | 'account_email'
  | 'folder'
  | 'labels'
>;

export function entryOfDetail(d: Shown): Entry {
  return {
    id: d.id,
    accountId: d.account_id,
    folder: d.folder,
    isRead: d.is_read,
    isStarred: d.is_starred,
    labels: d.labels,
  };
}
