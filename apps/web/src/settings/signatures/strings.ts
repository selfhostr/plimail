// The texts of Réglages > Signatures.
import { defineStrings } from '../../i18n/core.ts';
export const sg = defineStrings('settings.signatures.strings.sg', {
  templates: 'Modèles de réponse',
  newTemplate: 'Nouveau modèle',
  editTemplate: 'Modifier le modèle',
  templatesEmpty: 'Aucun modèle pour l’instant.',
  templatePlaceholder: 'Remerciements, Rendez-vous…',
  templateContent: 'Texte du modèle',
  deleteTemplateTitle: (name: string) => `Supprimer le modèle « ${name} » ?`,
  deleteTemplateBody: 'Cette action est définitive.',
  library: 'Signatures',
  listLabel: 'Signatures',
  newSignature: 'Nouvelle signature',
  empty: 'Aucune signature.',
  emptyPreview: 'Signature vide',
  usedBy: (n: number) => `Utilisée par ${n}`,
  unused: 'Inutilisée',
  menu: (name: string) => `Plus d'actions : ${name}`,
  rename: 'Renommer',
  edit: 'Modifier',
  remove: 'Supprimer',

  name: 'Nom',
  namePlaceholder: 'Travail, Perso…',
  create: 'Créer',
  createTitle: 'Nouvelle signature',
  editTitle: 'Modifier la signature',
  renameTitle: 'Renommer la signature',
  contentLabel: 'Contenu de la signature',
  limit: 'Vous avez atteint la limite de 100 signatures.',
  lossy:
    "Cette signature contient des tableaux, des images collées ou une mise en forme que l'éditeur ne sait pas garder. Si vous enregistrez, ils seront retirés. Pour garder la signature telle quelle, renommez-la seulement.",

  deleteTitle: (name: string) => `Supprimer « ${name} » ?`,
  deleteBody: (users: string[]) =>
    users.length
      ? `Elle est utilisée par ${users.join(', ')}. Ils n'auront plus de signature. Cette action est définitive.`
      : "Aucun compte ni aucune identité ne l'utilise. Cette action est définitive.",
  deleteConfirm: 'Supprimer',

  assignments: 'Signature de chaque compte',
  account: (name: string) => `Compte ${name}`,
  none: 'Aucune',
  likeAccount: 'Celle du compte',
  accountSignature: (name: string) => `Signature de ${name}`,
  aliasSignature: (email: string) => `Signature de ${email}`,
  identity: 'Autre adresse d’envoi',
  addSignature: 'Ajouter la signature',
  addSignatureTo: (name: string) => `Ajouter la signature de ${name}`,
  addSignatureLabel: (name: string) => `Ajouter la signature, ${name}`,
  noAccounts: 'Aucun compte pour le moment.',
  assignError: 'Impossible de changer la signature. Réessayez dans un instant.',
  toggleError: 'Impossible de changer ce réglage. Réessayez dans un instant.',

  bold: 'Gras',
  italic: 'Italique',
  link: 'Lien',
  linkUrl: 'Adresse du lien',
  linkApply: 'Appliquer',
  linkRemove: 'Retirer le lien',
  list: 'Liste à puces',
  formatting: 'Mise en forme',

  image: 'Insérer une image',
  imageUploading: "Envoi de l'image…",
  imageHint: 'PNG, JPEG, GIF ou WebP, 5 Mo au plus. Vous pouvez aussi coller ou glisser une image.',
  imageType: 'Choisissez une image PNG, JPEG, GIF ou WebP.',
  imageTooLarge:
    "L'image est trop lourde. Choisissez-en une plus petite (1 Mo au plus une fois enregistrée).",
  imageQuota:
    "Vous avez atteint la limite de 50 images de signature. Retirez-en de vos signatures avant d'en ajouter.",
  imageRate: "Trop d'images envoyées d'un coup. Réessayez dans une minute.",
  imageUnreadable: "Cette image n'a pas pu être lue.",
  imageError: "Impossible d'envoyer l'image. Réessayez dans un instant.",
});
