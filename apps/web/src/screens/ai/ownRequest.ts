// Whether the user asked, in words they typed, for their other mails to be looked at: the assistant then need not ask
// them whether it may. Told here, from what was typed, before the server or the model reads anything: neither a mail
// nor an answer has a say in it. In doubt the answer is no, and the question is one press longer.

const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('’', "'").toLowerCase();

const REFUSES =
  /\bn'|\b(?:ne|pas|sans|jamais|not|don't|without|never|nicht|ohne|keine?[nr]?|nie|non|senza)\b/;

const LOOKS =
  '\\b(?:re)?(?:cherch|trouv|fouill|regard|consult|search|find|look|check|browse|such|durchsuch|schau|cerca|trova|guarda|controlla|ritrova)[a-z]*\\b.{0,80}?';
const MAILS = '(?:e-?)?mails|messages|courriels|nachrichten|messaggi';

const PATTERNS = [
  // "cherche dans mes mails", "find Marc's quote in my other emails", "such in meinen E-Mails"
  `${LOOKS}\\b(?:mes|autres|my|other|previous|earlier|older|meine[nr]?|andere[nr]?|fruhere[nr]?|altere[nr]?)\\s(?:[a-z]+\\s){0,2}(?:${MAILS})\\b`,
  // Italian has one word for one mail and for several: what goes with it tells.
  `${LOOKS}\\b(?:mie|altre|precedenti)\\s(?:[a-z]+\\s){0,2}(?:e-?)?mail\\b`,
  // "retrouve les mails de Marc", "find the emails about the quote", not those of the thread open.
  `${LOOKS}\\b(?:${MAILS})\\s(?:de\\s|du\\s|des\\s|d'|avec\\s|sur\\s|from\\s|by\\s|about\\s|with\\s|von\\s|vom\\s|uber\\s|mit\\s)(?!(?:ce|cet|cette|this|these|dieser?|diesem)\\b)`,
  `${LOOKS}\\b(?:boite|messagerie|inbox|mailbox|postfach|posteingang|casella)\\b`,
  '\\bsearch\\s(?:in\\s|through\\s)?my\\s(?:e-?)?mail\\b',
].map((p) => new RegExp(p));

/** A meeting is prepared from the mails of its guests. With a mail open, "prepare" may be about that mail alone. */
const PREPARES =
  /\b(?:prepar|vorbereit|bereite)[a-z]*(?:-moi)?\s(?:me\s|for\s)?(?:mon|ma|mes|ce|cette|la|le|my|the|this|mein(?:e|en)?|den|die|das|il|mio|mia|questa|questo)\s(?:[a-z]+\s)?(?:reunion|rendez-vous|seance|meeting|appointment|termin|sitzung|besprechung|riunione|appuntamento)/;

/** `typed`: no part of the text was pasted or dropped. */
export function asksForOtherMails(text: string, o: { typed: boolean; mailOpen: boolean }): boolean {
  const said = text.trim();
  if (!o.typed || said.length > 300 || said.includes('\n')) return false;
  const t = fold(said);
  if (REFUSES.test(t)) return false;
  return PATTERNS.some((p) => p.test(t)) || (!o.mailOpen && PREPARES.test(t));
}
