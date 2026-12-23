// The sections of the administration and its title: what the router and the navigation of Réglages need, without
// the texts of the pages (`strings.ts`), which load with the administration's chunk. Their names in the navigation
// are `t.admin` of the shell's strings.

export type AdminSectionId =
  | 'users'
  | 'signup'
  | 'email'
  | 'backup'
  | 'ai'
  | 'chat'
  | 'bots'
  | 'health'
  | 'audit';

export const adminSectionIds: readonly AdminSectionId[] = [
  'users',
  'signup',
  'email',
  'backup',
  'ai',
  'chat',
  'bots',
  'health',
  'audit',
];

/**
 * Whether the user may open a page: the instance's admins all of them but the bots, which belong to an organisation
 * of the chat and are for its admins (specs/api/chat-bots.md).
 */
export function mayOpen(
  page: AdminSectionId,
  isAdmin: boolean,
  chatRole: string | null | undefined,
): boolean {
  return page === 'bots' ? chatRole === 'admin' : isAdmin;
}

/** The page `/settings/admin` and the old `/admin` open on. */
export const firstAdminSection: AdminSectionId = 'users';

export function isAdminSectionId(value: string): value is AdminSectionId {
  return (adminSectionIds as readonly string[]).includes(value);
}

export const adminTitle = 'Administration';
