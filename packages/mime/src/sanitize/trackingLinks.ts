// Serve time, on a stored (sanitized) body: click-tracking parameters taken out of links. Never
// written back. Only the query parameters below go; the rest of each href is kept byte for byte
// (no URL re-serialization), and a link whose host is itself a click-tracking redirect is left as it
// is, since its destination is not in the URL.
import { type AttrEdit, editTag, scanTags } from './tags.ts';
import { decodeAttr, encodeAttr } from './text.ts';

// Parameters that only identify the recipient or the campaign to the sender's analytics. Matched on
// the decoded name, case-insensitively.
const TRACKING_PARAMS = new Set([
  // Google Analytics / Ads
  'gclid',
  'gclsrc',
  'dclid',
  'gbraid',
  'wbraid',
  '_ga',
  '_gl',
  // Meta, Microsoft, Yandex, Twitter, TikTok, Instagram, LinkedIn
  'fbclid',
  'msclkid',
  'yclid',
  'twclid',
  'ttclid',
  'igshid',
  'li_fat_id',
  // Mailchimp
  'mc_cid',
  'mc_eid',
  // HubSpot
  '_hsenc',
  '_hsmi',
  '__hssc',
  '__hstc',
  '__hsfp',
  'hsctatracking',
  // Marketo, Vero, Omeda, Klaviyo, Sendinblue/Brevo, Iterable, Oracle Eloqua
  'mkt_tok',
  'vero_id',
  'vero_conv',
  'oly_anon_id',
  'oly_enc_id',
  '_kx',
  'sib_id',
  '_bta_tid',
  '_bta_c',
  'elqtrackid',
  'elqtrack',
]);

const isTrackingParam = (name: string): boolean => {
  const n = name.toLowerCase();
  return n.startsWith('utm_') || TRACKING_PARAMS.has(n);
};

const paramName = (pair: string): string => {
  const raw = pair.split('=', 1)[0] ?? '';
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
};

// `href` without its tracking parameters, or null when it has none (or is not an http(s) URL).
export function withoutTrackingParams(href: string): string | null {
  if (!/^\s*https?:/i.test(href)) return null;
  const hash = href.indexOf('#');
  const beforeHash = hash === -1 ? href : href.slice(0, hash);
  const fragment = hash === -1 ? '' : href.slice(hash);
  const q = beforeHash.indexOf('?');
  if (q === -1) return null;
  const pairs = beforeHash.slice(q + 1).split('&');
  const kept = pairs.filter((pair) => pair === '' || !isTrackingParam(paramName(pair)));
  if (kept.length === pairs.length) return null;
  const query = kept.filter((pair) => pair !== '').join('&');
  return `${beforeHash.slice(0, q)}${query ? `?${query}` : ''}${fragment}`;
}

// The HTML with every <a href> stripped of its tracking parameters; `stats.links` counts the links
// changed.
export function stripTrackingLinks(html: string, stats: { links?: number } = {}): string {
  let links = 0;
  const out = html
    ? scanTags(html, {
        tag(tag) {
          if (tag.name !== 'a' && tag.name !== 'area') return undefined;
          const edits: AttrEdit[] = [];
          for (const attr of tag.attrs) {
            if (attr.name !== 'href' || attr.valueStart === -1) continue;
            const clean = withoutTrackingParams(decodeAttr(attr.value));
            if (clean === null) continue;
            edits.push({ attr, value: encodeAttr(clean).replace(/'/g, '&#39;') });
          }
          if (!edits.length) return undefined;
          links += 1;
          return editTag(tag, edits);
        },
      })
    : html;
  stats.links = links;
  return out;
}
