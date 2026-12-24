// What a person's page in the administration says (admin/UserPage.tsx).
import type { DavErrorReason } from '@plimail/contract';
import { defineStrings } from '../../i18n/core.ts';

export const adu = defineStrings('admin.person.strings.adu', {
  back: 'Utilisateurs',
  gone: 'Cette personne n’existe plus.',
  security: 'Connexion',
  mfa: 'Exiger la double authentification',
  mfaGeneral: (required: boolean) => (required ? 'Réglage général (exigée)' : 'Réglage général (non exigée)'),
  mfaExempt: 'Pas pour cette personne',
  mfaUntil: 'Jusqu’à ce qu’elle active la sienne',
  mfaOn: 'Double authentification',
  mfaActive: 'Activée',
  mfaFailed: 'Le réglage n’a pas pu être enregistré.',
  totpSetup:
    'Cette instance exige la double authentification : activez d’abord la vôtre dans Réglages, Sécurité et données.',
  noPassword: 'Votre compte n’a pas de mot de passe : cette action n’est pas possible depuis ce compte.',
  tooNew: {
    password: (time: string) =>
      `Votre mot de passe a été changé il y a moins d’une heure : il ne peut pas encore confirmer votre identité. Possible à partir de ${time}.`,
    totp: (time: string) =>
      `Votre application d’authentification a été ajoutée il y a moins d’une heure : elle ne peut pas encore confirmer votre identité. Possible à partir de ${time}.`,
    passkey: 'Une clé d’accès enregistrée plus tôt le peut dès maintenant.',
  },
  reasons: {
    auth_refused: 'Identifiants refusés.',
    unreachable: 'Le serveur ne répond pas.',
    not_found: 'Rien trouvé à cette adresse.',
    sync_failed: 'Le serveur a donné une réponse inattendue.',
  } as Record<DavErrorReason, string>,
  refusals: {
    reauth_required: 'Identité non confirmée : rien n’a été changé.',
    user_gone: 'Cette personne n’existe plus.',
    browser_only: 'Cette action se fait depuis un navigateur.',
    no_caldav: 'Aucun agenda trouvé sur les serveurs de ce compte mail.',
    mail_password_host: 'Ce serveur n’est pas celui du compte mail : saisissez son mot de passe.',
    mail_password_confirm: 'Ressaisissez le mot de passe du compte mail pour ce serveur.',
  } as Record<string, string>,
  words: {
    mailEmpty: 'Aucun compte mail.',
    davEmpty: 'Aucun compte.',
    removeMail: (name: string, email: string) =>
      `${name} (${email}) disparaît de Plimail pour cette personne. Son courrier reste sur le serveur.`,
    microsoft: 'Seule la personne peut connecter un compte Microsoft, depuis ses propres réglages.',
    fromMail: 'Utiliser un de ses comptes mail',
    senderHint: 'Affiché à ceux qui reçoivent ses messages.',
    codeSent: 'Code envoyé à cette adresse : la personne le saisit depuis son compte.',
  },
});
