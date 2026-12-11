// The signature that will go under the text, as it reads in the message, its images in their place
// (signature.ts): the identity's own, removable here.
import { Fragment } from 'react';
import s from './Compose.module.css';
import { IconChipClose } from './icons.tsx';
import { signatureHasImage, signatureParts } from './signature.ts';
import { tc } from './strings.ts';

export function SignatureBlock(props: {
  html: string | null;
  off: boolean;
  onToggle: (off: boolean) => void;
}) {
  const { html, off, onToggle } = props;
  if (!html) return null;
  if (off) {
    return (
      <div className={s.signatureOff}>
        <button type="button" className={s.linkBtn} onClick={() => onToggle(false)}>
          {tc.addSignature}
        </button>
      </div>
    );
  }
  const parts = signatureParts(html);
  return (
    <section aria-label={tc.signature} className={s.signature}>
      <p className={s.signatureText}>
        {parts.map((part, i) =>
          'src' in part ? (
            <img
              // biome-ignore lint/suspicious/noArrayIndexKey: the parts never move; an image may be there twice
              key={i}
              className={s.signatureImage}
              src={part.src}
              alt={part.alt}
              width={part.width}
              height={part.height}
              decoding="async"
              referrerPolicy="no-referrer"
            />
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts never move
            <Fragment key={i}>{part.text}</Fragment>
          ),
        )}
        {!parts.some((part) => 'src' in part) && signatureHasImage(html) ? (
          <span className={s.signatureNote}> {tc.signatureImage}</span>
        ) : null}
      </p>
      <button
        type="button"
        className={s.fileX}
        aria-label={tc.removeSignature}
        title={tc.removeSignature}
        onClick={() => onToggle(true)}
      >
        <IconChipClose />
      </button>
    </section>
  );
}
