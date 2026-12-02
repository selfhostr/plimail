import { buildPath, route } from '@plimail/client';
import { useState } from 'react';
import { faviconDomain } from './format.ts';
import { IconPerson } from './icons.tsx';
import s from './MessageList.module.css';

/** Domains whose favicon failed to load in this session: asked once, then the person icon straight away. */
const missing = new Set<string>();

export function faviconUrl(domain: string): string {
  return buildPath(route('senderFavicons.get').path, { domain });
}

/** The sender's square: its domain's favicon, or a person when there is none. Decorative. */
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
        <IconPerson />
      )}
    </span>
  );
}

/** For tests: forget which favicons failed. */
export function resetFaviconCache() {
  missing.clear();
}
