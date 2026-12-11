// One mail with one attachment of every kind the viewer shows, plus a broken PDF, in the "Exemples" folder
// (`previewFiles.ts` builds the bytes). Its id is the one the viewer's tests open.
import { accounts, id } from './fixtures.ts';
import type { Mail } from './mailFixtures.ts';
import { previewFiles } from './previewFiles.ts';
import { SAFETY_FOLDER } from './safetyFixtures.ts';

export const PREVIEW_MAIL = id(7950);

const selfhostr = accounts[1] as (typeof accounts)[number];

export const previewMails: Mail[] = [
  {
    id: PREVIEW_MAIL,
    rank: 20,
    account: selfhostr,
    folder: SAFETY_FOLDER,
    threadId: '<7950@preview.test>',
    fromName: 'Sophie Martin',
    fromEmail: 'sophie.martin@perso.test',
    to: [{ name: '', email: selfhostr.email_address }],
    subject: 'Les documents de la réunion',
    when: [0, 8, 30],
    read: true,
    snippet: 'Tout est en pièce jointe.',
    paragraphs: ['Bonjour,', 'Tout est en pièce jointe.', 'Sophie'],
    attachments: Object.entries(previewFiles).map(([filename, f], i) => ({
      part: String(i + 2),
      filename,
      type: filename.endsWith('.csv') || filename.endsWith('.md') ? 'application/octet-stream' : f.type,
      size: f.bytes.length,
    })),
  },
];

/** The bytes of an attachment of the fixture mail, by file name. */
export const previewFile = (filename: string) => previewFiles[filename];
