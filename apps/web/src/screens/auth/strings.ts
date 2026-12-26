// French copy of the sign-in, recovery and lock screens. Moves to `packages/i18n` with the rest of the app.
import { defineStrings } from '../../i18n/core.ts';
export const a = defineStrings('screens.auth.strings.a', {
  brand: 'Plimail',
  tagline: 'Vos mails, vos messages et votre agenda',
  license: 'Open source, licence MIT',
  username: "Nom d'utilisateur",
  password: 'Mot de passe',
  newPassword: 'Nouveau mot de passe',
  confirmPassword: 'Confirmez le mot de passe',
  passwordHint: '8 caractères au moins.',
  showPassword: 'Afficher le mot de passe',
  hidePassword: 'Masquer le mot de passe',
  backToLogin: 'Retour à la connexion',

  login: {
    title: 'Connexion',
    submit: 'Se connecter',
    forgot: 'Mot de passe oublié ?',
    passkey: "Clé d'accès",
    phone: 'Téléphone',
    noAccount: 'Pas encore de compte ?',
    register: 'Créer un compte',
    passwordOff: 'La connexion par mot de passe est désactivée sur ce serveur.',
  },

  notice: {
    expired: 'Votre session a expiré. Reconnectez-vous pour reprendre où vous en étiez.',
    expiredDraft:
      "Votre session a expiré. Le texte que le serveur n'avait pas reçu est gardé dans ce navigateur : reconnectez-vous pour le retrouver. Il est effacé dans 7 jours, ou si quelqu'un d'autre se connecte ici.",
    expiredLost:
      "Votre session a expiré. Un texte ou un fichier que le serveur n'avait pas reçu est perdu : il ne pouvait pas être gardé dans ce navigateur. Reconnectez-vous.",
    lockedOut: 'Trop de codes PIN faux : la session a été fermée. Reconnectez-vous.',
    lockedOutDraft:
      "Trop de codes PIN faux : la session a été fermée, et le texte que le serveur n'avait pas reçu a été effacé. Reconnectez-vous.",
    pinForgotten: 'Reconnectez-vous, puis choisissez un nouveau code PIN.',
    reset:
      "Mot de passe changé. Connectez-vous avec le nouveau. Vos clés d'accès, vos navigateurs de confiance, vos applications et vos jetons d'API ont été déconnectés : ajoutez de nouveau vos clés d'accès dans Réglages > Sécurité.",
    restored:
      "Une sauvegarde a été restaurée : elle ne contient pas d'administrateur du nom de votre compte. Reconnectez-vous avec un compte de la sauvegarde.",
    signedOut: 'Vous êtes déconnecté.',
    sso: "La connexion unique n'est pas disponible sur ce serveur.",
  },

  signOutWaiting: {
    title: 'Déconnexion en attente',
    body: "Le serveur n'a pas répondu : votre session y est encore ouverte. Elle sera fermée dès que le réseau revient. Gardez cette page ouverte jusque-là, surtout si l'ordinateur n'est pas le vôtre.",
  },

  leave: {
    title: "Un message n'est pas enregistré",
    body: "Le serveur ne l'a pas encore reçu. Si vous vous déconnectez maintenant, il est perdu.",
    go: 'Se déconnecter quand même',
  },

  second: {
    title: 'Vérification en deux étapes',
    totpHint: "Saisissez le code à 6 chiffres affiché par votre application d'authentification.",
    emailHint: (hint: string) => `Un code à 6 chiffres vient d'être envoyé à ${hint}.`,
    code: 'Code',
    remember: 'Se souvenir de cet appareil',
    submit: 'Vérifier',
    resend: 'Renvoyer le code',
    resent: (hint: string) => `Nouveau code envoyé à ${hint}.`,
    back: 'Utiliser un autre compte',
    enrollTitle: 'Activez la vérification en deux étapes',
    enrollHint:
      "Ce serveur l'exige. Scannez ce code avec votre application d'authentification, puis saisissez le code qu'elle affiche.",
    qr: "Code QR à scanner avec l'application d'authentification",
    secret: 'Ou saisissez cette clé à la main',
    enrollSubmit: 'Activer et se connecter',
    enrollLoading: 'Préparation du code…',
    codesTitle: 'Vos codes de secours',
    codesHint:
      "Gardez-les en lieu sûr : ils ne seront plus affichés. Chaque code ne sert qu'une fois, à la place du code de l'application.",
    codesDone: "J'ai noté mes codes",
  },

  register: {
    title: 'Créer un compte',
    hint: "Choisissez votre nom d'utilisateur et votre mot de passe.",
    inviteFor: (email: string) => `Invitation pour ${email}.`,
    setupHint: 'Ce serveur n’a pas encore d’administrateur : ce premier compte le sera.',
    setupCode: 'Code d’installation',
    setupWhere:
      'Il est écrit dans le journal du serveur. Avec Docker\u00a0: «\u00a0docker compose logs plimail\u00a0», la dernière ligne «\u00a0Setup code\u00a0».',
    setupNeeded: 'Saisissez le code d’installation.',
    setupWrong:
      'Ce code n’est pas le bon. Si le serveur a redémarré, prenez le dernier écrit dans le journal.',
    submit: 'Créer le compte',
    closedTitle: 'Inscriptions fermées',
    closedHint:
      'Ce serveur accepte de nouveaux comptes sur invitation. Demandez un lien à votre administrateur.',
    badInvite:
      "Ce lien d'invitation a expiré ou a déjà servi. Demandez-en un nouveau à votre administrateur.",
    haveAccount: 'Déjà un compte ?',
  },

  forgot: {
    title: 'Mot de passe oublié',
    hint: "Indiquez l'adresse de récupération de votre compte. Vous y recevrez un lien pour choisir un nouveau mot de passe.",
    email: 'Adresse de récupération',
    submit: 'Envoyer le lien',
    sent: "Si un compte utilise cette adresse, un lien valable une heure vient d'y être envoyé.",
    noEmail: "Pas d'adresse de récupération ? Votre administrateur peut changer votre mot de passe.",
  },

  reset: {
    title: 'Nouveau mot de passe',
    hint: 'Choisissez le mot de passe de votre compte. Vos autres sessions seront fermées.',
    submit: 'Changer le mot de passe',
    missing: "Ce lien n'est pas complet. Rouvrez le lien reçu par mail, ou demandez-en un nouveau.",
    askAgain: 'Demander un nouveau lien',
  },

  lock: {
    title: 'Session verrouillée',
    pin: 'Code PIN',
    unlocking: 'Déverrouillage…',
    wrong: 'Code incorrect.',
    triesLeft: (n: number) =>
      `Code incorrect. Encore ${n} ${n === 1 ? 'essai' : 'essais'}, puis la session se ferme.`,
    forgot: 'Code oublié ?',
    signOut: 'Se déconnecter',
    noPin: "Aucun code PIN n'est défini pour ce compte : déconnectez-vous, puis reconnectez-vous.",
  },

  newPin: {
    title: 'Nouveau code PIN',
    hint: 'Choisissez le code qui déverrouillera votre session : 4 à 6 chiffres.',
    pin: 'Nouveau code PIN',
    confirm: 'Confirmez le code',
    submit: 'Enregistrer le code',
    later: 'Plus tard',
    format: 'Le code doit faire 4 à 6 chiffres.',
    mismatch: 'Les deux codes ne sont pas identiques.',
    expired:
      'Le délai est dépassé. Choisissez le code dans Réglages > Sécurité et données, ou reconnectez-vous pour le faire ici.',
  },

  errors: {
    required: 'Remplissez ce champ.',
    credentials: "Nom d'utilisateur ou mot de passe incorrect.",
    tooMany: "Trop d'essais. La connexion est bloquée quelques minutes : réessayez plus tard.",
    tooManyCodes: "Trop d'essais. Reconnectez-vous dans quelques minutes.",
    timedOut: 'Le délai est dépassé. Reconnectez-vous.',
    code: "Code incorrect. Vérifiez que l'heure de votre appareil est juste, puis réessayez.",
    emailCode: 'Code incorrect ou expiré.',
    resendWait: 'Attendez quelques minutes avant de demander un nouveau code.',
    smtpOff:
      "L'envoi de mails est désactivé sur ce serveur. Votre administrateur peut changer votre mot de passe.",
    server: 'Le serveur ne répond pas. Réessayez dans un instant.',
    passwordShort: 'Le mot de passe doit faire 8 caractères au moins.',
    passwordLong: 'Le mot de passe est trop long (72 octets au plus).',
    passwordMismatch: 'Les deux mots de passe ne sont pas identiques.',
    usernameTaken: "Ce nom d'utilisateur est déjà pris.",
    usernameInvalid:
      "Ce nom d'utilisateur n'est pas valable (1 à 120 caractères, sans caractère de contrôle).",
    registerClosed: 'Les inscriptions se font sur invitation.',
    email: "Cette adresse n'est pas valable.",
    resetLink: 'Ce lien a expiré ou a déjà servi.',
    passkeyCancelled: "Connexion par clé d'accès annulée.",
    passkeyRefused: "Cette clé d'accès ne permet pas de vous connecter.",
    passkeyExpired: 'La demande a expiré. Réessayez.',
    passkeyUnavailable: "Les clés d'accès ne sont pas disponibles à cette adresse du serveur.",
  },
} as const);
