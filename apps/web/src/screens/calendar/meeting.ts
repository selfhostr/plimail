import type { Occurrence } from '../../app/api.ts';
import { placesOf, type Shown } from './merge.ts';
import { tc } from './moreStrings.ts';

/** The services whose links open a call. A link of another host is not taken for one: « Rejoindre » must join. */
const HOSTS = [
  'zoom.us',
  'zoom.com',
  'meet.google.com',
  'teams.microsoft.com',
  'teams.live.com',
  'webex.com',
  'whereby.com',
  'meet.jit.si',
  'gotomeeting.com',
  'gotomeet.me',
  'kmeet.infomaniak.com',
];

/** The link of the call an event takes place in, from its place or else its notes; only https, only a known service. */
export function meetingLink(o: Pick<Occurrence, 'location' | 'description'>): string | null {
  for (const text of [o.location, o.description]) {
    for (const [found] of (text ?? '').matchAll(/https:\/\/[^\s<>"']+/gi)) {
      try {
        const url = new URL(found.replace(/[.,;:!?)\]]+$/, ''));
        if (url.username || url.password) continue;
        if (HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))) return url.href;
      } catch {
        // Not a link after all.
      }
    }
  }
  return null;
}

/** Where an event takes place; a place that is only the link of a call is said in a word. */
export function placeText(o: Shown): string {
  return placesOf(o)
    .map((place) =>
      /^https:\S+$/.test(place) && meetingLink({ location: place, description: null }) ? tc.videoCall : place,
    )
    .filter((place, i, all) => all.indexOf(place) === i)
    .join(', ');
}
