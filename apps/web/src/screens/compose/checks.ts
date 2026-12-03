// What is asked before a message leaves: an empty subject, or a file the text mentions but that is not
// attached. Only the user's own text counts: the quoted original of a reply is not read.

export type Warning = 'noSubject' | 'missingAttachment';

/** French, English and German wordings of "attached", as whole words. */
const MENTIONS = [
  /\bci-?joint(e|s|es)?\b/i,
  /\bpi[eè]ces?[\s-]+jointes?\b/i,
  /\ben\s+(pi[eè]ce\s+)?(annexe|attachement)\b/i,
  /\bje\s+(te|vous)\s+joins\b/i,
  /\bjoint\s+(le|la|les|un|une)\b/i,
  /\battach(ed|ment|ments|ing)\b/i,
  /\bplease\s+find\s+enclosed\b/i,
  /\b(im\s+)?anhang\b/i,
  /\bangeh[aä]ngt\b/i,
];

/** The text of the message without the lines of a quote (`> …`) pasted into it. */
function ownText(text: string): string {
  return text
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('>'))
    .join('\n');
}

export function mentionsAttachment(text: string): boolean {
  const own = ownText(text);
  return MENTIONS.some((re) => re.test(own));
}

export function preSendWarnings(d: {
  subject: string;
  text: string;
  attachments: number;
  forwarded: number;
}): Warning[] {
  const out: Warning[] = [];
  if (!d.subject.trim()) out.push('noSubject');
  if (d.attachments + d.forwarded === 0 && mentionsAttachment(`${d.subject}\n${d.text}`))
    out.push('missingAttachment');
  return out;
}
