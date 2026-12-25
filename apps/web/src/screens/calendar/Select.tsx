import type { SelectHTMLAttributes } from 'react';
import s from './Pickers.module.css';

/** A native list of choices in the form's filled look; `block` takes the whole line, `swatch` a colour first. */
export function Select({
  block = false,
  swatch,
  className,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { block?: boolean; swatch?: string | undefined }) {
  return (
    <span className={s.choice} data-block={block || undefined} data-swatch={swatch ? '' : undefined}>
      {swatch && <span aria-hidden="true" className={s.swatch} style={{ background: swatch }} />}
      <select className={[s.pill, className].filter(Boolean).join(' ')} {...props} />
    </span>
  );
}
