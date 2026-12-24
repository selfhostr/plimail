import type { Shape } from '../../i18n/core.ts';
import type { sg as fr } from './strings.ts';

export const sg: Shape<typeof fr> = {
  templates: 'Modelli di risposta',
  newTemplate: 'Nuovo modello',
  editTemplate: 'Modifica modello',
  templatesEmpty: 'Nessun modello.',
  templatePlaceholder: 'Grazie, Appuntamento…',
  templateContent: 'Testo del modello',
  deleteTemplateTitle: (name: string) => `Eliminare il modello «${name}»?`,
  deleteTemplateBody: "L'operazione non può essere annullata.",
  library: 'Firme',
  listLabel: 'Firme',
  newSignature: 'Nuova firma',
  empty: 'Nessuna firma.',
  emptyPreview: 'Firma vuota',
  usedBy: (n: number) => `Usata da ${n}`,
  unused: 'Non usata',
  menu: (name: string) => `Altre azioni: ${name}`,
  rename: 'Rinomina',
  edit: 'Modifica',
  remove: 'Elimina',

  name: 'Nome',
  namePlaceholder: 'Lavoro, Personale…',
  create: 'Crea',
  createTitle: 'Nuova firma',
  editTitle: 'Modifica firma',
  renameTitle: 'Rinomina firma',
  contentLabel: 'Contenuto della firma',
  limit: 'Hai raggiunto il limite di 100 firme.',
  lossy:
    "Questa firma contiene tabelle, immagini incollate o formattazioni che l'editor non può mantenere. Se salvi, verranno rimosse. Per conservare la firma così com'è, rinominala soltanto.",

  deleteTitle: (name: string) => `Eliminare «${name}»?`,
  deleteBody: (users: string[]) =>
    users.length
      ? `È usata da ${users.join(', ')}. Non avranno più una firma. L'operazione non può essere annullata.`
      : "Nessun account o identità la usa. L'operazione non può essere annullata.",
  deleteConfirm: 'Elimina',

  assignments: 'Firma di ogni account',
  account: (name: string) => `Account ${name}`,
  none: 'Nessuna',
  likeAccount: "Quella dell'account",
  accountSignature: (name: string) => `Firma per ${name}`,
  aliasSignature: (email: string) => `Firma di ${email}`,
  identity: 'Altro indirizzo di invio',
  addSignature: 'Aggiungi la firma',
  addSignatureTo: (name: string) => `Aggiungi la firma di ${name}`,
  addSignatureLabel: (name: string) => `Aggiungi la firma, ${name}`,
  noAccounts: 'Nessun account.',
  assignError: 'Impossibile modificare la firma. Riprova tra un attimo.',
  toggleError: 'Impossibile modificare questa impostazione. Riprova tra un attimo.',

  bold: 'Grassetto',
  italic: 'Corsivo',
  link: 'Link',
  linkUrl: 'Indirizzo del link',
  linkApply: 'Applica',
  linkRemove: 'Rimuovi link',
  list: 'Elenco puntato',
  formatting: 'Formattazione',

  image: "Inserisci un'immagine",
  imageUploading: "Caricamento dell'immagine…",
  imageHint: "PNG, JPEG, GIF o WebP, al massimo 5 MB. Puoi anche incollare o trascinare un'immagine.",
  imageType: "Scegli un'immagine PNG, JPEG, GIF o WebP.",
  imageTooLarge:
    "L'immagine è troppo grande. Scegline una più piccola (al massimo 1 MB dopo il salvataggio).",
  imageQuota:
    'Hai raggiunto il limite di 50 immagini nelle firme. Rimuovine alcune dalle tue firme prima di aggiungerne altre.',
  imageRate: 'Troppe immagini inviate insieme. Riprova tra un minuto.',
  imageUnreadable: 'Impossibile leggere questa immagine.',
  imageError: "Impossibile caricare l'immagine. Riprova tra un attimo.",
};
