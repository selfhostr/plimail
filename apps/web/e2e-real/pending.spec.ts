// Parcours 4 and 5 need screens that are not on main yet. Each turns into a real test when its PR lands.
import { test } from './fixtures.ts';

test('envoyer un mail : il arrive dans Mailpit, une copie dans Envoyés sur IMAP', async () => {
  test.fixme(true, "L'écran Écrire (#224) n'est pas sur main : le web ne sait pas encore envoyer.");
});

test('rechercher un mail du serveur et l’ouvrir depuis les résultats', async () => {
  test.fixme(
    true,
    "La recherche et la palette ⌘K (#241) ne sont pas sur main : le champ Rechercher n'agit pas.",
  );
});
