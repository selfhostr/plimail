import { buildPath, route } from '@plimail/client';
import { useState } from 'react';
import { faviconDomain } from './format.ts';
import s from './MessageList.module.css';

/** Domains whose favicon failed to load in this session: asked once, then the initial straight away. */
const missing = new Set<string>();

export function faviconUrl(domain: string): string {
  return buildPath(route('senderFavicons.get').path, { domain });
}

/** Stable hue (0-359) of an address: the same sender gets the same color everywhere. */
export function avatarHue(email: string | null): number {
  let h = 0;
  for (const ch of (email ?? '').trim().toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) % 360;
  return h;
}

/** First letter or digit of the address (upper case), `?` when there is none. */
export function avatarInitial(email: string | null): string {
  const m = /[\p{L}\p{N}]/u.exec((email ?? '').trim());
  return m ? m[0].toUpperCase() : '?';
}

/** The sender's square: its domain's favicon, or the initial of the address on a color derived from it. Decorative. */
export function Favicon({ email }: { email: string | null }) {
  const domain = faviconDomain(email);
  const [failed, setFailed] = useState(false);
  const showImage = domain !== null && !failed && !missing.has(domain);
  return (
    <span className={s.fav} aria-hidden="true">
      {showImage ? (
        <img
          className={s.favImg}
          src={faviconUrl(domain)}
          alt=""
          width={32}
          height={32}
          loading="lazy"
          decoding="async"
          onError={() => {
            missing.add(domain);
            setFailed(true);
          }}
        />
      ) : (
        <span
          data-avatar-initial=""
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '100%',
            height: '100%',
            background: `hsl(${avatarHue(email)} 42% 32%)`,
            color: '#fff',
            fontWeight: 600,
            fontSize: 14,
            lineHeight: 1,
          }}
        >
          {avatarInitial(email)}
        </span>
      )}
    </span>
  );
}

/** For tests: forget which favicons failed. */
export function resetFaviconCache() {
  missing.clear();
}
