// The picker's emoji: the frequent ones first, then a list to search by French or English words. A reaction
// is a single emoji sequence (specs/api/mail-send.md#mailsendsendreaction).
import { fold } from '../palette/commands.ts';

export type Emoji = { char: string; words: string };

/** What most reactions are: shown without searching. */
export const frequent: readonly Emoji[] = [
  { char: '👍', words: 'pouce en l’air ok oui approuvé thumbs up' },
  { char: '❤️', words: 'coeur cœur amour heart love' },
  { char: '😂', words: 'rire mort de rire lol joie laugh' },
  { char: '🎉', words: 'fête bravo félicitations tada party' },
  { char: '🙏', words: 'merci prière s’il te plaît thanks please' },
  { char: '👀', words: 'yeux je regarde vu eyes look' },
  { char: '✅', words: 'fait validé coche check done' },
  { char: '😮', words: 'surpris étonné wow surprised' },
  { char: '😢', words: 'triste pleure sad cry' },
  { char: '🔥', words: 'feu top génial fire hot' },
];

const more: readonly Emoji[] = [
  { char: '👎', words: 'pouce en bas non refusé thumbs down' },
  { char: '👏', words: 'applaudissements bravo clap' },
  { char: '🙌', words: 'mains levées célébrer raised hands' },
  { char: '💪', words: 'bras fort muscle courage strong' },
  { char: '🤝', words: 'poignée de main accord deal handshake' },
  { char: '🤔', words: 'réfléchit doute hmm thinking' },
  { char: '😀', words: 'sourire content smile grin' },
  { char: '😊', words: 'sourire heureux happy blush' },
  { char: '😄', words: 'sourire joyeux grin' },
  { char: '😅', words: 'sueur gêné soulagé sweat smile' },
  { char: '🥹', words: 'ému touché yeux humides touched' },
  { char: '😍', words: 'amoureux yeux cœur love eyes' },
  { char: '😎', words: 'cool lunettes sunglasses' },
  { char: '😉', words: 'clin d’œil wink' },
  { char: '🙂', words: 'sourire léger slight smile' },
  { char: '😬', words: 'gêne grimace oups awkward grimace' },
  { char: '😱', words: 'choqué peur scream' },
  { char: '😡', words: 'colère énervé angry' },
  { char: '😴', words: 'fatigué dort sleep' },
  { char: '🤯', words: 'tête qui explose bluffé mind blown' },
  { char: '🥳', words: 'fête anniversaire party' },
  { char: '😭', words: 'sanglots pleure fort sob' },
  { char: '🫡', words: 'salut reçu bien reçu salute' },
  { char: '🫶', words: 'mains cœur love hands' },
  { char: '💯', words: 'cent parfait hundred' },
  { char: '⭐', words: 'étoile star' },
  { char: '✨', words: 'étincelles brillant sparkles' },
  { char: '🚀', words: 'fusée lancement rocket launch' },
  { char: '🎯', words: 'cible objectif target' },
  { char: '💡', words: 'idée ampoule idea' },
  { char: '📌', words: 'épingle noté pin' },
  { char: '📎', words: 'trombone pièce jointe paperclip' },
  { char: '📅', words: 'calendrier date calendar' },
  { char: '⏰', words: 'réveil heure alarm' },
  { char: '⏳', words: 'sablier attente en cours hourglass' },
  { char: '❌', words: 'croix non erreur cross' },
  { char: '⚠️', words: 'attention avertissement warning' },
  { char: '❓', words: 'question interrogation question' },
  { char: '❗', words: 'important exclamation' },
  { char: '➕', words: 'plus ajouter plus' },
  { char: '👋', words: 'salut bonjour au revoir wave hello' },
  { char: '🤞', words: 'doigts croisés espoir fingers crossed' },
  { char: '✌️', words: 'victoire paix peace victory' },
  { char: '👌', words: 'parfait ok perfect' },
  { char: '🤷', words: 'ne sais pas haussement d’épaules shrug' },
  { char: '🙈', words: 'singe yeux cachés gêne monkey' },
  { char: '☕', words: 'café pause coffee' },
  { char: '🍕', words: 'pizza' },
  { char: '🍻', words: 'bières santé cheers beer' },
  { char: '🎂', words: 'gâteau anniversaire cake' },
  { char: '🌟', words: 'étoile brillante glowing star' },
  { char: '🌈', words: 'arc-en-ciel rainbow' },
  { char: '☀️', words: 'soleil sun' },
  { char: '🐛', words: 'bug insecte' },
  { char: '🛠️', words: 'outils réparer tools fix' },
  { char: '🔒', words: 'verrou sécurité lock' },
  { char: '🏆', words: 'trophée victoire trophy' },
  { char: '💬', words: 'bulle message commentaire speech' },
  { char: '📣', words: 'mégaphone annonce megaphone' },
  { char: '🧠', words: 'cerveau intelligent brain' },
];

/** The emoji whose name or keywords hold every word typed; the frequent ones when nothing is typed. */
export function searchEmoji(input: string): readonly Emoji[] {
  const words = fold(input).split(/\s+/).filter(Boolean);
  if (words.length === 0) return frequent;
  return [...frequent, ...more].filter((e) => {
    const haystack = fold(`${e.char} ${e.words}`);
    return words.every((w) => haystack.includes(w));
  });
}
