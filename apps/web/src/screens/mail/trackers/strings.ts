// The texts of the trackers count at the top of a mail: what the server kept from the reader.
import { defineStrings, plural } from '../../../i18n/core.ts';

export const tr = defineStrings('screens.mail.trackers.strings.tr', {
  count: (n: number) => `${n} ${plural(n, { one: 'traceur bloqué', other: 'traceurs bloqués' })}`,
  pixels: (n: number) => `${n} ${plural(n, { one: 'pixel espion', other: 'pixels espions' })}`,
  links: (n: number) => `${n} ${plural(n, { one: 'lien de suivi', other: 'liens de suivi' })}`,
  why: "Ils auraient signalé à l'expéditeur que vous avez ouvert ce mail.",
});
