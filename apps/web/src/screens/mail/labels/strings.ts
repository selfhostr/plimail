// Texts of the labels: the menus that apply them, the chips that show them and the settings page.
import { defineStrings } from '../../../i18n/core.ts';

export const lb = defineStrings('screens.mail.labels.strings.lb', {
  menu: 'Étiquettes',
  newLabel: 'Nouvelle étiquette…',
  bulk: 'Étiquettes de la sélection',
  partial: (some: number, all: number) => `${some} sur ${all}`,
  chips: 'Étiquettes',
  more: (n: number) => `+${n}`,
  done: {
    added: (name: string) => `Étiquette « ${name} » ajoutée.`,
    removed: (name: string) => `Étiquette « ${name} » retirée.`,
    many: 'Étiquettes mises à jour.',
  },
  errors: {
    apply: "L'étiquette n'a pas pu être appliquée.",
    applySome: (n: number) =>
      n === 1 ? "1 mail n'a pas pu être étiqueté." : `${n} mails n'ont pas pu être étiquetés.`,
    network: "Pas de connexion : l'étiquette n'a pas été appliquée.",
    create: "L'étiquette n'a pas pu être créée.",
    exists: 'Une étiquette porte déjà ce nom.',
    limit: 'Vous avez atteint la limite de 100 étiquettes.',
    unsupported: (n: number) =>
      n === 1
        ? "Le serveur de ce mail n'accepte pas les étiquettes dans ce dossier : rien n'a été posé."
        : `Le serveur n'accepte pas les étiquettes dans le dossier de ${n} mails : rien n'y a été posé.`,
  },
  settings: {
    intro:
      "Une étiquette se pose sur n'importe quel mail, de n'importe quel compte. Elle est gardée sur le serveur IMAP, où vos autres applications la retrouvent.",
    group: 'Vos étiquettes',
    new: 'Nouvelle étiquette',
    empty: "Aucune étiquette pour l'instant.",
    list: 'Liste des étiquettes',
    menu: (name: string) => `Actions pour l'étiquette ${name}`,
    edit: 'Renommer ou changer la couleur',
    remove: 'Supprimer',
    createTitle: 'Nouvelle étiquette',
    editTitle: "Modifier l'étiquette",
    name: 'Nom',
    namePlaceholder: 'Factures, Voyage, À relire…',
    color: 'Couleur',
    colorOption: (hex: string) => `Couleur ${hex}`,
    create: 'Créer',
    deleteTitle: (name: string) => `Supprimer l'étiquette « ${name} » ?`,
    deleteBody:
      "Elle disparaît de tous vos mails dans Plimail. Sur le serveur, la marque invisible reste sur les mails déjà étiquetés : elle ne s'affiche plus nulle part.",
    deleteConfirm: 'Supprimer',
    note: "Les étiquettes sont stockées comme des mots-clés IMAP. Dans un dossier dont le serveur n'en accepte pas (il ne l'annonce pas dans PERMANENTFLAGS), l'étiquette est refusée et Plimail le dit.",
  },
});
