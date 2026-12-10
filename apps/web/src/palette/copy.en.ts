import type { Shape } from '../i18n/core.ts';
import type { pk as fr } from './copy.ts';

export const pk: Shape<typeof fr> = {
  keywords: {
    compose: 'new mail message write compose',
    newTask: 'todo task add',
    newList: 'tasks list todo add',
    newContact: 'address book card add',
    importContacts: 'address book vcard vcf file',
    newEvent: 'appointment meeting calendar add',
    unified: 'mail inbox',
    folder: 'folder mailbox',
    mail: 'screen',
    calendar: 'screen calendar',
    contacts: 'screen address book',
    tasks: 'screen todo',
    help: 'shortcuts faq documentation help',
    about: 'version licence credits',
    whatsnew: 'news version update',
    settings: 'setting preference option',
  },
};
