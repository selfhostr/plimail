// The sections of the administration: what the router and the navigation of Réglages need, without
// the texts of the pages (`strings.ts`), which load with the administration's chunk. Their names in the navigation
// are `t.admin` of the shell's strings.

/** In the order of the navigation (SettingsNav.tsx): people, what the server sends and pays for, its health. */
export const adminSectionGroups = [
  ['users', 'signup', 'chat', 'bots'],
  ['services', 'email'],
  ['health', 'backup', 'audit'],
] as const;

export type AdminSectionId = (typeof adminSectionGroups)[number][number];

export const adminSectionIds: readonly AdminSectionId[] = adminSectionGroups.flat();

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

/** The page an address names; « Assistant IA » became « Services et clés », anything unknown opens the first. */
export function adminSection(value: string): AdminSectionId {
  if (value === 'ai') return 'services';
  return adminSectionIds.find((id) => id === value) ?? firstAdminSection;
}
