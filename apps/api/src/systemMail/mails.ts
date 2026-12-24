// The mails the server sends on its own behalf, one function each: `lang` and what is in it, and out come the subject,
// the text and the HTML. What a mail says to somebody who asked for nothing never tells whether an account exists.
import { de } from './de.ts';
import { en } from './en.ts';
import { fr } from './fr.ts';
import { it } from './it.ts';
import type { MailLanguage } from './language.ts';
import { type RenderedMail, renderMail } from './render.ts';
import type { MailTexts, SecurityChange, SignedOutWhy } from './texts.ts';

const TEXTS: Record<MailLanguage, MailTexts> = { fr, en, de, it };

/** The words of the pages the server draws itself. */
export const pageTexts = (lang: MailLanguage) => TEXTS[lang].page;

export function signInCodeMail(lang: MailLanguage, code: string): RenderedMail {
  const t = TEXTS[lang].signInCode;
  return renderMail(lang, { subject: t.subject, code: { label: t.label, value: code }, intro: t.body });
}

/** The subject holds the code, at its end: the server also finds this mail again by it (accounts/verificationMails.ts). */
export function verificationMail(
  lang: MailLanguage,
  address: string,
  code: string,
  minutes: number,
): RenderedMail {
  const t = TEXTS[lang].verification;
  return renderMail(lang, {
    subject: t.subject(code),
    code: { label: t.label, value: code },
    intro: t.body(address, minutes),
  });
}

/** The code of a verification mail, in any language: alone at the end of its line, after a colon. */
export function verificationCodeIn(text: string | null | undefined): string | null {
  return /:[ \u00a0]?(\d{8})[ \t\r]*$/m.exec(text ?? '')?.[1] ?? null;
}

export function resetMail(lang: MailLanguage, url: string): RenderedMail {
  const t = TEXTS[lang].reset;
  return renderMail(lang, { ...t, link: { label: t.button, url } });
}

export function recoveryConfirmMail(lang: MailLanguage, url: string): RenderedMail {
  const t = TEXTS[lang].recoveryConfirm;
  return renderMail(lang, { ...t, link: { label: t.button, url } });
}

/** To the address that no longer is one; `now` is the new one, masked, or null when there is none. */
export function recoveryChangedMail(lang: MailLanguage, username: string, now: string | null): RenderedMail {
  const t = TEXTS[lang].recoveryChanged;
  return renderMail(lang, { subject: t.subject, intro: t.body(username, now) });
}

export function securityMail(
  lang: MailLanguage,
  username: string,
  what: SecurityChange,
  ip: string | null,
): RenderedMail {
  const t = TEXTS[lang].security;
  return renderMail(lang, {
    subject: t.subject,
    intro: [t.what[what](username), ...(ip ? [t.from(ip)] : []), t.notYou],
  });
}

export function signedOutMail(lang: MailLanguage, username: string, why: SignedOutWhy): RenderedMail {
  const t = TEXTS[lang].signedOut;
  return renderMail(lang, { subject: t.subject, intro: [`${t.what(username)} ${t.why[why]}`, ...t.after] });
}

const DATE_TAGS: Record<MailLanguage, string> = { fr: 'fr', en: 'en-GB', de: 'de', it: 'it' };

export function deletionMail(lang: MailLanguage, username: string, when: Date): RenderedMail {
  const t = TEXTS[lang].deletion;
  const date = new Intl.DateTimeFormat(DATE_TAGS[lang], { dateStyle: 'long', timeZone: 'UTC' }).format(when);
  return renderMail(lang, { subject: t.subject, intro: t.body(username, date) });
}

export function inviteMail(lang: MailLanguage, url: string, days: number): RenderedMail {
  const t = TEXTS[lang].invite;
  return renderMail(lang, {
    subject: t.subject,
    intro: t.intro,
    link: { label: t.button, url },
    outro: t.outro(days),
  });
}
