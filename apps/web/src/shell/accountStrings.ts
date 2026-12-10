// French copy of the account switcher (several users signed in on this browser).
import { defineStrings } from '../i18n/core.ts';
export const acc = defineStrings('shell.accountStrings.acc', {
  section: 'Utilisateurs connectés',
  switchTo: (name: string) => `Passer à ${name}`,
  locked: 'verrouillé',
  add: 'Ajouter un utilisateur',
  full: (max: number) => `${max} utilisateurs au plus sur ce navigateur`,
  continueAs: (name: string) => `Continuer en tant que ${name}`,
  signedInHere: 'Déjà connectés sur ce navigateur',
  failed: "La bascule n'a pas abouti : la session de cet utilisateur a peut-être pris fin.",
} as const);
