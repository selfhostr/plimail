// The signature that will go under the text, as text (signature.ts): the identity's own, removable here.
import { shownImages } from '../../settings/signatures/images.ts';
import { SignatureThumbs } from '../../settings/signatures/Thumbs.tsx';
import s from './Compose.module.css';
import { IconChipClose } from './icons.tsx';
import { signatureHasImage, signatureText } from './signature.ts';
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
  const text = signatureText(html);
  return (
    <section aria-label={tc.signature} className={s.signature}>
      <p className={s.signatureText}>
        {text}
        {shownImages(html).length ? (
          <span className={s.signatureImages}>
            <SignatureThumbs html={html} large />
          </span>
        ) : signatureHasImage(html) ? (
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
