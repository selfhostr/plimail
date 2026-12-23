import { defineStrings } from '../../i18n/core.ts';
export const n = defineStrings('settings.notifications.strings.n', {
  soundTitle: 'Sons',
  soundsLabel: 'Sons',
  soundsHint:
    'Un son différent pour un nouveau mail, un message de discussion, un rappel de l’agenda et un message envoyé, quand l’application est ouverte.',
  soundLabel: 'Son d’un nouveau mail',
  soundNone: 'Aucun son',
  volumeLabel: 'Volume',
  previewLabel: 'Aperçu',
  previewKinds: { chat: 'Discussion', calendar: 'Agenda' },
  preview: 'Écouter',
  previewing: 'Lecture…',
  browserTitle: 'Ce navigateur',
  pushLabel: 'Notifications push',
  states: {
    on: 'Activées',
    open: 'Tant que Plimail est ouvert',
    off: 'Désactivées',
    ask: 'Non activées',
    denied: 'Bloquées par le navigateur',
    unsupported: 'Indisponibles',
  },
  enable: 'Activer',
  disable: 'Désactiver',
  offHelp:
    'Activez-les pour être prévenu des nouveaux mails, des rappels de l’agenda et des messages de la messagerie, même onglet fermé.',
  onHelp:
    'Ce navigateur est prévenu des nouveaux mails, des rappels de l’agenda et des messages de la messagerie.',
  openHelp:
    'Le push ne marche pas dans ce navigateur : les notifications n’arrivent que tant que Plimail est ouvert dans un onglet, même en arrière-plan.',
  deniedHelp:
    "Ce navigateur bloque les notifications de Plimail : rien n'arrivera tant qu'elles sont bloquées. Autorisez-les dans les réglages du site (l'icône à gauche de l'adresse), puis rechargez la page.",
  unsupported: 'Ce navigateur ne gère pas les notifications push (service worker ou PushManager absent).',
  table: {
    title: 'Par source',
    source: 'Source',
    computer: 'Ordinateur',
    phone: 'Téléphone',
    mail: 'Courrier',
    chat: 'Messagerie',
    calendar: 'Rappels de l’agenda',
    all: (count: number) => `Toutes les conversations (${count})`,
    fewer: 'Seulement celles qui diffèrent',
    cell: (name: string, place: string) => `Notifications de ${name} : ${place}`,
    reminders: (account: string) => `Rappels de ${account}`,
  },
  accountsEmpty: "Aucun compte mail pour l'instant.",
  muted: (name: string) => `Notifications de ${name}`,
  // Folders of each account
  foldersToggle: (name: string) => `Dossiers qui notifient pour ${name}`,
  foldersSummary: (labels: string[]) =>
    labels.length === 0
      ? 'Aucun dossier'
      : labels.length <= 2
        ? labels.join(', ')
        : `${labels.length} dossiers`,
  foldersLabel: (name: string) => `Dossiers de ${name}`,
  foldersHint: 'Un nouveau mail dans un dossier coché envoie une notification.',
  foldersError: 'Impossible de charger les dossiers.',
  // Important senders
  vipsTitle: 'Expéditeurs importants',
  vipsHint: 'Leurs mails notifient toujours, même pendant les heures calmes et hors des dossiers cochés.',
  vipsLabel: 'Expéditeurs importants',
  vipsEmpty: "Aucun pour l'instant.",
  vipAddress: 'Adresse',
  vipPlaceholder: 'nom@exemple.org',
  vipInvalid: "Ce n'est pas une adresse mail.",
  vipRemoveShort: 'Retirer',
  vipRemove: (address: string) => `Retirer ${address}`,
  // Muted threads
  threadsTitle: 'Fils en sourdine',
  threadsHint: "Les nouveaux mails de ces fils arrivent sans notification, même d'un expéditeur important.",
  threadsLabel: 'Fils en sourdine',
  threadsEmpty: 'Aucun fil en sourdine. Dans un mail, menu « … » › Couper les notifications du fil.',
  threadUnmute: 'Réactiver',
  threadUnmuteLabel: (subject: string) => `Réactiver les notifications de « ${subject} »`,
  noSubject: '(sans objet)',
  // Quiet hours
  quietTitle: 'Heures calmes',
  quietHint: (zone: string) =>
    `Pas de notification pendant ces heures, sauf des expéditeurs importants. Fuseau : ${zone}.`,
  quietRow: 'Heures calmes',
  quietFrom: 'De',
  quietTo: 'À',
  quietDays: 'Jours',
  quietNow: 'En ce moment : calme',
  quietNotNow: 'En ce moment : notifications actives',
  days: ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'],
  // From the reading pane
  muteThread: 'Couper les notifications du fil',
  unmuteThread: 'Réactiver les notifications du fil',
  threadMuted: 'Ce fil ne notifiera plus.',
  threadUnmuted: 'Ce fil notifie de nouveau.',
  vipAdd: 'Toujours notifier pour cet expéditeur',
  vipDrop: 'Ne plus toujours notifier pour cet expéditeur',
  vipAdded: (address: string) => `Les mails de ${address} notifieront toujours.`,
  saveFailed: "Le réglage de notification n'a pas pu être enregistré.",
  vipRemoved: (address: string) => `${address} n'est plus un expéditeur important.`,
});
