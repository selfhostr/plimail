// Texts of "Analysé par Plimail", the attachment scan of the server (mail.getAttachmentScan): the badge of each
// attachment, the reason of each warning and the note on what the scan does. Exported for every layout of the
// attachments block.
import { defineStrings } from '../../../i18n/core.ts';

export const scanText = defineStrings('screens.mail.safety.strings.scanText', {
  /** The label beside the ⓘ of the attachments block. */
  label: 'Analysé par Plimail',
  /** The ⓘ button's accessible name. */
  infoButton: "À propos de l'analyse des pièces jointes",
  /** The ⓘ tooltip. */
  scanInfo:
    "Plimail vérifie le nom et le contenu de chaque pièce jointe sur votre serveur : programmes déguisés, fausses extensions, macros, archives chiffrées, PDF avec du JavaScript. Rien ne quitte le serveur. C'est une analyse automatique, pas un antivirus : un fichier sans alerte n'est pas forcément sûr.",
  verdict: {
    ok: 'Aucun risque repéré',
    warn: 'À vérifier',
    danger: 'Dangereux',
  },
  /** Shown when the server only read the name (too large, or the fetch failed). */
  notScanned: 'Contenu non analysé : seul le nom a été vérifié.',
  /** The last line of the question before a download the scan asks about. */
  advice: "Ne l'ouvrez que si vous attendiez ce fichier de cet expéditeur.",
  reasons: {
    dangerousExtension: 'Fichier exécutable',
    riskyExtension: 'Type de fichier qui peut contenir du code',
    doubleExtension: 'Double extension : le vrai type est caché',
    hiddenName: 'Nom trompeur : des caractères invisibles changent son sens',
    typeMismatch: "Le contenu ne correspond pas à l'extension",
    executableContent: 'Programme déguisé en document',
    macros: 'Document avec macros',
    encryptedArchive: "Archive chiffrée : son contenu n'a pas pu être analysé",
    encryptedDocument: "Document protégé par mot de passe : son contenu n'a pas pu être analysé",
    archiveExecutable: 'Archive contenant un programme',
    pdfScript: 'PDF avec du JavaScript ou une action automatique',
  },
  /** The badge's accessible name: the verdict, then the reasons. */
  badge: (verdict: string, reasons: string) => (reasons ? `${verdict} : ${reasons}` : verdict),
});
