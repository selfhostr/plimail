// The sections of the administration: what the router and the navigation of Réglages need, without
// the texts of the pages (`strings.ts`), which load with the administration's chunk. Their names in the navigation
// are `t.admin` of the shell's strings.

/** In the order of the navigation: people, services, maintenance (`adminGroups` in SettingsNav.tsx). */
export const adminSectionIds = [
  'users',
  'signup',
  'chat',
  'services',
  'email',
  'health',
  'backup',
  'audit',
] as const;

export type AdminSectionId = (typeof adminSectionIds)[number];

/** The page `/settings/admin` and the old `/admin` open on. */
export const firstAdminSection: AdminSectionId = 'users';

/** The page an address names; « Assistant IA » became « Services et clés », anything unknown opens the first. */
export function adminSection(value: string): AdminSectionId {
  if (value === 'ai') return 'services';
  return adminSectionIds.find((id) => id === value) ?? firstAdminSection;
}
