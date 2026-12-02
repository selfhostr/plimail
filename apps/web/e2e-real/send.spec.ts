// Parcours 4 needs the Écrire screen, not on main yet: it turns into a real test when #224 lands.
import { test } from './fixtures.ts';

test('envoyer un mail : il arrive dans Mailpit, une copie dans Envoyés sur IMAP', async () => {
  test.fixme(true, "L'écran Écrire (#224) n'est pas sur main : le web ne sait pas encore envoyer.");
});
