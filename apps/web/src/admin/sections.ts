// The sections of the administration and its title: what the router and the navigation of Réglages need, without
// the texts of the pages (`strings.ts`), which load with the administration's chunk. Their names in the navigation
// are `t.admin` of the shell's strings.

export type AdminSectionId =
  | 'users'
  | 'signup'
  | 'email'
  | 'oauth'
  | 'backup'
  | 'ai'
  | 'chat'
  | 'health'
  | 'audit';

export const adminSectionIds: readonly AdminSectionId[] = [
  'users',
  'signup',
  'email',
  'oauth',
  'backup',
  'ai',
  'chat',
  'health',
  'audit',
];

/** The page `/settings/admin` and the old `/admin` open on. */
export const firstAdminSection: AdminSectionId = 'users';

export function isAdminSectionId(value: string): value is AdminSectionId {
  return (adminSectionIds as readonly string[]).includes(value);
}

export const adminTitle = 'Administration';
