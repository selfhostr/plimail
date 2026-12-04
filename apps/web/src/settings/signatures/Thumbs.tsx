// The images of a signature as small thumbnails, for the library and the composer: this server's uploaded
// ones, and the https and data: ones a signature may keep (see `shownImages`).
import { shownImages } from './images.ts';
import s from './Thumbs.module.css';

export function SignatureThumbs({
  html,
  max = 3,
  large = false,
}: {
  html: string;
  max?: number;
  /** The composer's size, where the signature is checked before it goes. */
  large?: boolean;
}) {
  const images = shownImages(html).slice(0, max);
  if (!images.length) return null;
  return (
    <span className={s.thumbs}>
      {images.map((img, i) => (
        <img
          // biome-ignore lint/suspicious/noArrayIndexKey: the same image may be in a signature twice
          key={`${img.src}-${i}`}
          className={large ? `${s.thumb} ${s.large}` : s.thumb}
          src={img.src}
          alt={img.alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
        />
      ))}
    </span>
  );
}
