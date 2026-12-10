// What the "Quoi de neuf" panel lists. Hard-coded until the release notes come from the server.
import { cl } from './extra.ts';

/** A function, not a list: the text follows the language in force. */
export function news(): { title: string; text: string }[] {
  return cl.news.map((n) => ({ title: n.title, text: n.text }));
}
