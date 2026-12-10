// The pages of the administration, its title and the names of its pages: what the router and the navigation of
// Réglages need, without the texts of the pages (`strings.ts`), which load with the administration's chunk.

export type AdminSectionId = 'users' | 'signup' | 'email' | 'backup' | 'ai' | 'health' | 'audit';

export const adminSectionIds: readonly AdminSectionId[] = [
  'users',
  'signup',
  'email',
  'backup',
  'ai',
  'health',
  'audit',
];

/** The page `/settings/admin` and the old `/admin` open on. */
export const firstAdminSection: AdminSectionId = 'users';

export function isAdminSectionId(value: string): value is AdminSectionId {
  return (adminSectionIds as readonly string[]).includes(value);
}

export const adminTitle = 'Administration';

export const adminSectionNames = {
  users: 'Utilisateurs',
  signup: 'Inscriptions',
  email: 'E-mail système',
  backup: 'Sauvegarde',
  ai: 'Assistant IA',
  health: 'Santé',
  audit: "Journal d'audit",
} as const satisfies Record<AdminSectionId, string>;
