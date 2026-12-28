import { describe, expect, it } from 'vitest';
import {
  accountMarkAddsInfo,
  avatarEmail,
  cleanName,
  faviconDomain,
  fileSize,
  groupLabel,
  initial,
  participants,
  readingDate,
  recipients,
  rowLabel,
  rowTime,
  senderLabel,
  shownSnippet,
  threadTime,
} from './format.ts';

const now = new Date(2026, 10, 30, 12, 0); // Monday 30 November 2026, noon
const at = (day: number, h: number, m: number, month = 10, year = 2026) =>
  new Date(year, month, day, h, m).toISOString();

describe('day groups and times', () => {
  it('names today, then everything older (each row carries its own date)', () => {
    expect(groupLabel(at(30, 9, 52), now)).toBe("Aujourd'hui");
    expect(groupLabel(at(29, 20, 41), now)).toBe('Plus anciens');
    expect(groupLabel(at(26, 8, 0), now)).toBe('Plus anciens');
    expect(groupLabel(at(2, 8, 0, 9, 2025), now)).toBe('Plus anciens');
    expect(groupLabel(null, now)).toBe('Sans date');
  });

  it('prints the hour today, "Hier" yesterday, the day before that', () => {
    expect(rowTime(at(30, 9, 52), now)).toBe('09:52');
    expect(rowTime(at(29, 20, 41), now)).toBe('Hier');
    expect(rowTime(at(23, 14, 20), now)).toBe('23 nov.');
  });

  it('says "Hier" for a message of an open thread, which has no heading', () => {
    expect(threadTime(at(30, 8, 15), now)).toBe('08:15');
    expect(threadTime(at(29, 17, 5), now)).toBe('Hier');
  });

  it('dates the open message with its day unless it is today', () => {
    expect(readingDate(at(30, 9, 52), now)).toBe('09:52');
    expect(readingDate(at(23, 14, 20), now)).toBe('23 nov., 14:20');
  });
});

describe('people', () => {
  const own = new Set(['noe@selfhostr.test']);

  it('calls the user "Moi", else uses the name, else the address', () => {
    expect(senderLabel({ name: 'Noé', email: 'NOE@selfhostr.test' }, own)).toBe('Moi');
    expect(senderLabel({ name: ' Mathieu ', email: 'm@x.test' }, own)).toBe('Mathieu');
    expect(senderLabel({ name: '', email: 'm@x.test' }, own)).toBe('m@x.test');
    expect(senderLabel({ name: null, email: null }, own)).toBe('(sans expéditeur)');
  });

  it('names who sent mail went to in the list, not "Moi"', () => {
    const me = { name: 'Noé', email: 'noe@selfhostr.test' };
    const mathieu = { name: 'Mathieu', email: 'm@x.test' };
    expect(rowLabel(me, [mathieu], own)).toBe('Mathieu');
    expect(rowLabel(me, [mathieu, { name: '', email: 's@x.test' }], own)).toBe('Mathieu, s@x.test');
    expect(rowLabel(me, [{ name: 'Noé', email: 'NOE@selfhostr.test' }], own)).toBe('Moi');
    expect(rowLabel(me, null, own)).toBe('Moi');
    expect(rowLabel(mathieu, [me], own)).toBe('Mathieu');
  });

  it('names the people of a conversation: opener, last writer, who it went to, first names and "moi"', () => {
    const claire = { name: 'Claire Dubois', email: 'claire@x.test' };
    const marc = { name: 'Marc Fontaine', email: 'marc@x.test' };
    const me = { name: 'Noé', email: 'NOE@selfhostr.test' };
    expect(participants({ opener: claire, newest: claire, recipients: [[me, marc], null] }, own)).toBe(
      'Claire, moi, Marc',
    );
    expect(participants({ opener: me, newest: claire, recipients: [[me]] }, own)).toBe('Moi, Claire');
    expect(participants({ opener: claire, newest: claire, recipients: [] }, own)).toBe('Claire Dubois');
    expect(participants({ opener: me, newest: me, recipients: [[me]] }, own)).toBe('Moi');
    expect(
      participants(
        {
          opener: claire,
          newest: marc,
          recipients: [[me, { name: '', email: 'list@x.test' }, { name: 'Ana Ruiz', email: 'ana@x.test' }]],
        },
        own,
      ),
    ).toBe('Claire, Marc, moi, list@x.test +1');
  });

  it('lists recipients by name when known', () => {
    expect(
      recipients([
        [{ name: '', email: 'noe@selfhostr.ch' }],
        [{ name: 'Sophie Martin', email: 's@x.test' }],
        null,
      ]),
    ).toBe('noe@selfhostr.ch, Sophie Martin');
  });

  it('names the receiving mailbox by its address, never by the name the account carries', () => {
    const own = new Set(['yeti@x.test']);
    expect(
      recipients(
        [[{ name: 'Yeti SRL', email: 'Yeti@x.test' }], [{ name: 'Sophie Martin', email: 's@x.test' }]],
        own,
      ),
    ).toBe('Yeti@x.test, Sophie Martin');
  });

  it('drops the address that old imported names carry', () => {
    expect(cleanName('no-reply@infomaniak.com (Infomaniak)')).toBe('Infomaniak');
    expect(cleanName('Martin Élodie (elodie.martin@studio.example)')).toBe('Martin Élodie');
    expect(cleanName('Sophie Martin <s@x.test>')).toBe('Sophie Martin');
    expect(cleanName('I, TSRL')).toBe('I, TSRL');
    expect(senderLabel({ name: 'a@x.test (TSRL)', email: 'a@x.test' }, new Set())).toBe('TSRL');
  });

  it('takes the first letter for the avatar', () => {
    expect(initial('mathieu')).toBe('M');
    expect(initial('Élodie')).toBe('É');
    expect(initial('  ')).toBe('?');
  });

  it('gives mail we sent the first recipient ’s avatar, not our own domain', () => {
    const own = new Set(['noe@perso.ch', 'alias@perso.ch']);
    const to = [{ email: 'Info@Raiffeisen.ch' }, { email: 'b@x.ch' }];
    expect(avatarEmail('noe@perso.ch', to, own)).toBe('Info@Raiffeisen.ch');
    // our own addresses are skipped; with nobody else, it stays ours
    expect(avatarEmail('NOE@perso.ch', [{ email: 'alias@perso.ch' }, { email: 'c@y.ch' }], own)).toBe(
      'c@y.ch',
    );
    expect(avatarEmail('noe@perso.ch', [{ email: 'alias@perso.ch' }], own)).toBe('noe@perso.ch');
    expect(avatarEmail('noe@perso.ch', null, own)).toBe('noe@perso.ch');
    // mail we received keeps its sender
    expect(avatarEmail('info@raiffeisen.ch', [{ email: 'noe@perso.ch' }], own)).toBe('info@raiffeisen.ch');
    expect(avatarEmail(null, to, own)).toBeNull();
  });

  it('asks a favicon for company domains, not for mail providers', () => {
    expect(faviconDomain('info@raiffeisen.ch')).toBe('raiffeisen.ch');
    expect(faviconDomain('Sophie.Martin@GMAIL.com')).toBeNull();
    expect(faviconDomain('no-domain')).toBeNull();
    expect(faviconDomain(null)).toBeNull();
    // The server answers 400 for a reserved last label: no request is made.
    for (const email of ['a@lab.test', 'a@banque.example', 'a@pc.local', 'a@x.home.arpa', 'a@wiki.internal'])
      expect(faviconDomain(email), email).toBeNull();
    expect(faviconDomain('a@testing.ch')).toBe('testing.ch');
  });
});

describe('attachments', () => {
  it('prints sizes as the mockup does', () => {
    expect(fileSize(240 * 1024)).toBe('240 Ko');
    expect(fileSize(18 * 1024)).toBe('18 Ko');
    expect(fileSize(Math.round(1.2 * 1024 * 1024))).toBe('1,2 Mo');
    expect(fileSize(500)).toBe('500 o');
    expect(fileSize(0)).toBe('');
  });
});

describe('accountMarkAddsInfo', () => {
  const mark = { name: 'Perso' };
  const mine = ['noe@perso.ch', 'alias@perso.ch'];
  it('is redundant when the mail went to the mailbox itself or to one of its aliases', () => {
    expect(accountMarkAddsInfo(mark, [{ email: 'Noe@Perso.ch' }], mine)).toBe(false);
    expect(accountMarkAddsInfo(mark, [{ email: 'x@y.ch' }, { email: 'alias@perso.ch' }], mine)).toBe(false);
  });
  it('is redundant when the mailbox is named by an address the recipients already show', () => {
    expect(accountMarkAddsInfo({ name: 'hello@firme.example' }, [{ email: 'hello@firme.example' }], [])).toBe(
      false,
    );
  });
  it('says which mailbox received a mail sent to somebody else (a list, a bcc, a forward)', () => {
    expect(accountMarkAddsInfo(mark, [{ email: 'list@forum.org' }], mine)).toBe(true);
    expect(accountMarkAddsInfo(mark, [], mine)).toBe(true);
  });
  it('has nothing to say without a mark (a single mailbox)', () => {
    expect(accountMarkAddsInfo(undefined, [{ email: 'a@b.ch' }], mine)).toBe(false);
  });
});

describe('the start of a mail', () => {
  it('says that a mail is encrypted instead of its marker', () => {
    expect(shownSnippet('-----BEGIN PGP MESSAGE-----')).toBe('Message chiffré');
    expect(shownSnippet('Bonjour')).toBe('Bonjour');
    expect(shownSnippet(null)).toBe('');
  });
});
