// The uploaded images of a signature as small thumbnails, for the library and the composer. Only this
// server's signature images are shown (same origin, the session cookie): a remote picture would load from
// elsewhere and a data: one is not kept by the editor.
import { uploadedImages } from './images.ts';
import s from './Thumbs.module.css';

export function SignatureThumbs({ html, max = 3 }: { html: string; max?: number }) {
  const images = uploadedImages(html).slice(0, max);
  if (!images.length) return null;
  return (
    <span className={s.thumbs}>
      {images.map((img, i) => (
        <img
          // biome-ignore lint/suspicious/noArrayIndexKey: the same image may be in a signature twice
          key={`${img.src}-${i}`}
          className={s.thumb}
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
