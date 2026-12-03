// French copy of the sign-in, recovery and lock screens. Moves to `packages/i18n` with the rest of the app.
export const a = {
  brand: 'Plimail',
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
    hint: 'Connectez-vous pour lire votre courrier.',
    submit: 'Se connecter',
    forgot: 'Mot de passe oublié ?',
    or: 'ou',
    passkey: "Se connecter avec une clé d'accès",
    noAccount: 'Pas encore de compte ?',
    register: 'Créer un compte',
    passwordOff: 'La connexion par mot de passe est désactivée sur ce serveur.',
  },

  notice: {
    expired: 'Votre session a expiré. Reconnectez-vous pour reprendre où vous en étiez.',
    lockedOut: 'Trop de codes PIN faux : la session a été fermée. Reconnectez-vous.',
    pinForgotten: 'Reconnectez-vous, puis choisissez un nouveau code PIN.',
    reset: 'Mot de passe changé. Connectez-vous avec le nouveau.',
    signedOut: 'Vous êtes déconnecté.',
    sso: "La connexion unique n'est pas disponible sur ce serveur.",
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
    help: 'Le 6e chiffre déverrouille. Entrée valide un code plus court.',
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
      'Le délai est dépassé. Choisissez le code dans Réglages > Sécurité, ou reconnectez-vous pour le faire ici.',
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
    pinWait: (wait: number) =>
      wait > 0
        ? `Trop d'essais. Attends ${wait} s avant de réessayer.`
        : "Trop d'essais. Attends un peu avant de réessayer.",
    codeNotSent:
      "Le code de connexion n'a pas pu être envoyé par mail. Réessaie plus tard, ou contacte ton administrateur.",
    passkeyCancelled: "Connexion par clé d'accès annulée.",
    passkeyRefused: "Cette clé d'accès ne permet pas de vous connecter.",
    passkeyExpired: 'La demande a expiré. Réessayez.',
    passkeyUnavailable: "Les clés d'accès ne sont pas disponibles à cette adresse du serveur.",
  },
} as const;
