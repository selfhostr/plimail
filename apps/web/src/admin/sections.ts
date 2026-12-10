// The sections of the administration and its title: what the router and the profile menu need, without the
// texts of the pages (`strings.ts`), which load with the administration's chunk.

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

export function isAdminSectionId(value: string): value is AdminSectionId {
  return (adminSectionIds as readonly string[]).includes(value);
}

export const adminTitle = 'Administration';
