import type { MailTexts } from './texts.ts';

const account = (username: string) => `compte Plimail «\u00a0${username}\u00a0»`;

export const fr: MailTexts = {
  signInCode: {
    subject: 'Votre code de connexion Plimail',
    label: 'Votre code de connexion',
    body: [
      'Il est valable 10 minutes.',
      'Si vous n’êtes pas en train de vous connecter, ne donnez ce code à personne et changez votre mot de passe.',
    ],
  },
  verification: {
    subject: (code) => `Votre code de vérification Plimail\u00a0: ${code}`,
    label: 'Votre code de vérification',
    body: (address, minutes) => [
      `Quelqu’un a demandé à utiliser ${address} dans Plimail. Le code est valable ${minutes} minutes.`,
      'Si ce n’est pas vous, ignorez ce mail.',
    ],
  },
  reset: {
    subject: 'Réinitialiser votre mot de passe Plimail',
    intro: ['Un nouveau mot de passe a été demandé pour votre compte Plimail.'],
    button: 'Choisir un nouveau mot de passe',
    outro: [
      'Le lien est valable 1 heure et ne sert qu’une fois.',
      'Si vous n’avez rien demandé, ignorez ce mail\u00a0: votre mot de passe ne change pas.',
    ],
  },
  recoveryConfirm: {
    subject: 'Confirmez votre adresse de secours Plimail',
    intro: [
      'Cette adresse a été saisie comme adresse de secours d’un compte Plimail. Une fois confirmée, elle recevra les liens pour changer de mot de passe et les codes de connexion.',
    ],
    button: 'Confirmer cette adresse',
    outro: [
      'Le lien est valable 24 heures.',
      'Si vous n’avez rien demandé, ignorez ce mail\u00a0: l’adresse ne sera pas utilisée.',
    ],
  },
  recoveryChanged: {
    subject: 'Votre adresse de secours Plimail a changé',
    body: (username, now) => [
      now
        ? `L’adresse de secours du ${account(username)} est maintenant ${now}.`
        : `L’adresse de secours du ${account(username)} a été supprimée.`,
      'L’adresse qui reçoit ce mail ne recevra plus ni lien de mot de passe ni code de connexion.',
      'Si ce n’est pas vous, connectez-vous et changez votre mot de passe, ou prévenez votre administrateur.',
    ],
  },
  security: {
    subject: 'Un changement de sécurité sur votre compte Plimail',
    what: {
      password_changed: (u) => `Le mot de passe du ${account(u)} a été changé.`,
      passkey_added: (u) => `Une clé d’accès a été ajoutée au ${account(u)}.`,
      totp_enabled: (u) => `La double authentification du ${account(u)} a été activée.`,
      totp_disabled: (u) => `La double authentification du ${account(u)} a été désactivée.`,
    },
    from: (ip) => `Adresse IP\u00a0: ${ip}`,
    notYou:
      'Si ce n’est pas vous, changez votre mot de passe depuis la page de connexion ou prévenez votre administrateur, puis regardez Réglages, Sécurité.',
  },
  signedOut: {
    subject: 'Votre compte Plimail a été déconnecté partout',
    what: (u) => `Le ${account(u)} a été déconnecté partout.`,
    why: {
      reset: 'Son mot de passe a été changé avec un lien envoyé à cette adresse.',
      password: 'Un administrateur lui a donné un nouveau mot de passe.',
      revoked: 'C’est un administrateur qui l’a fait.',
    },
    after: [
      'Tous les navigateurs et toutes les apps sont déconnectés. Les clés d’accès, les navigateurs de confiance et les jetons d’API sont supprimés.',
      'Connectez-vous avec le mot de passe, puis ajoutez de nouveau vos clés d’accès dans Réglages, Sécurité.',
      'Si vous ne vous y attendiez pas, prévenez votre administrateur.',
    ],
  },
  deletion: {
    subject: 'Votre compte Plimail va être supprimé',
    body: (username, date) => [
      `Le ${account(username)} sera supprimé le ${date}, avec ses réglages, ses règles, ses signatures, et les agendas et contacts gardés par Plimail.`,
      'D’ici là, il fonctionne comme avant. Vous pouvez annuler la suppression dans Réglages, Mes données.',
      'Vos mails restent chez votre fournisseur de mail.',
      'Si vous n’avez rien demandé, connectez-vous, annulez la suppression et changez votre mot de passe.',
    ],
  },
  invite: {
    subject: 'Votre invitation à rejoindre Plimail',
    intro: ['Vous pouvez créer votre compte Plimail avec cette invitation.'],
    button: 'Créer mon compte',
    outro: (days) => [
      `L’invitation est valable ${days} jour${days > 1 ? 's' : ''} et ne sert qu’une fois.`,
      'Si vous ne l’attendiez pas, ignorez ce mail.',
    ],
  },
  page: {
    home: 'Aller à Plimail',
    invalid: {
      title: 'Lien non valable',
      text: 'Ce lien a déjà servi, il a expiré, ou un lien plus récent a été envoyé. Rien n’a été changé.',
    },
    confirm: {
      title: 'Confirmer votre adresse de secours',
      text: (address, username) =>
        `Utiliser ${address} comme adresse de secours du ${account(username)}\u00a0? Elle recevra les liens pour changer de mot de passe et les codes de connexion.`,
      button: 'Confirmer',
    },
    taken: {
      title: 'Adresse déjà utilisée',
      text: 'Cette adresse est déjà l’adresse de secours d’un autre compte Plimail. Rien n’a été changé.',
    },
    done: {
      title: 'Adresse de secours confirmée',
      text: (address, username) => `${address} est maintenant l’adresse de secours du ${account(username)}.`,
    },
  },
};
