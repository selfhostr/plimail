// French copy of the sign-in, recovery and lock screens. Moves to `packages/i18n` with the rest of the app.
export const a = {
  brand: 'Plimail',
  username: "Nom d'utilisateur",
  password: 'Mot de passe',
  newPassword: 'Nouveau mot de passe',
  confirmPassword: 'Confirme le mot de passe',
  passwordHint: '8 caractères au moins.',
  showPassword: 'Afficher le mot de passe',
  hidePassword: 'Masquer le mot de passe',
  backToLogin: 'Retour à la connexion',

  login: {
    title: 'Connexion',
    hint: 'Connecte-toi pour lire ton courrier.',
    submit: 'Se connecter',
    forgot: 'Mot de passe oublié ?',
    or: 'ou',
    passkey: "Se connecter avec une clé d'accès",
    noAccount: 'Pas encore de compte ?',
    register: 'Créer un compte',
    passwordOff: 'La connexion par mot de passe est désactivée sur ce serveur.',
  },

  notice: {
    expired: 'Ta session a expiré. Reconnecte-toi pour reprendre où tu en étais.',
    lockedOut: 'Trop de codes PIN faux : la session a été fermée. Reconnecte-toi.',
    reset: 'Mot de passe changé. Connecte-toi avec le nouveau.',
    signedOut: 'Tu es déconnecté.',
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
    hint: "Choisis ton nom d'utilisateur et ton mot de passe.",
    inviteFor: (email: string) => `Invitation pour ${email}.`,
    submit: 'Créer le compte',
    closedTitle: 'Inscriptions fermées',
    closedHint:
      'Ce serveur accepte de nouveaux comptes sur invitation. Demande un lien à ton administrateur.',
    badInvite: "Ce lien d'invitation a expiré ou a déjà servi. Demande-en un nouveau à ton administrateur.",
    haveAccount: 'Déjà un compte ?',
  },

  forgot: {
    title: 'Mot de passe oublié',
    hint: "Indique l'adresse de récupération de ton compte. Tu y recevras un lien pour choisir un nouveau mot de passe.",
    email: 'Adresse de récupération',
    submit: 'Envoyer le lien',
    sent: "Si un compte utilise cette adresse, un lien valable une heure vient d'y être envoyé.",
    noEmail: "Pas d'adresse de récupération ? Ton administrateur peut changer ton mot de passe.",
  },

  reset: {
    title: 'Nouveau mot de passe',
    hint: 'Choisis le mot de passe de ton compte. Tes autres sessions seront fermées.',
    submit: 'Changer le mot de passe',
    missing: "Ce lien n'est pas complet. Rouvre le lien reçu par mail, ou demande-en un nouveau.",
    askAgain: 'Demander un nouveau lien',
  },

  lock: {
    title: 'Session verrouillée',
    hint: 'Saisis ton code PIN pour reprendre.',
    who: (name: string) => `Connecté en tant que ${name}.`,
    pin: 'Code PIN',
    submit: 'Déverrouiller',
    signOut: 'Se déconnecter',
    noPin: "Aucun code PIN n'est défini pour ce compte : déconnecte-toi, puis reconnecte-toi.",
  },

  errors: {
    required: 'Remplis ce champ.',
    credentials: "Nom d'utilisateur ou mot de passe incorrect.",
    tooMany: "Trop d'essais. La connexion est bloquée quelques minutes : réessaie plus tard.",
    tooManyCodes: "Trop d'essais. Reconnecte-toi dans quelques minutes.",
    timedOut: 'Le délai est dépassé. Reconnecte-toi.',
    code: "Code incorrect. Vérifie que l'heure de ton appareil est juste, puis réessaie.",
    emailCode: 'Code incorrect ou expiré.',
    resendWait: 'Attends quelques minutes avant de demander un nouveau code.',
    smtpOff:
      "L'envoi de mails est désactivé sur ce serveur. Ton administrateur peut changer ton mot de passe.",
    server: 'Le serveur ne répond pas. Réessaie dans un instant.',
    passwordShort: 'Le mot de passe doit faire 8 caractères au moins.',
    passwordLong: 'Le mot de passe est trop long (72 octets au plus).',
    passwordMismatch: 'Les deux mots de passe ne sont pas identiques.',
    usernameTaken: "Ce nom d'utilisateur est déjà pris.",
    usernameInvalid:
      "Ce nom d'utilisateur n'est pas valable (1 à 120 caractères, sans caractère de contrôle).",
    registerClosed: 'Les inscriptions se font sur invitation.',
    email: "Cette adresse n'est pas valable.",
    resetLink: 'Ce lien a expiré ou a déjà servi.',
    pin: 'Code PIN incorrect.',
    passkeyCancelled: "Connexion par clé d'accès annulée.",
    passkeyRefused: "Cette clé d'accès ne permet pas de te connecter.",
    passkeyExpired: 'La demande a expiré. Réessaie.',
    passkeyUnavailable: "Les clés d'accès ne sont pas disponibles à cette adresse du serveur.",
  },
} as const;
