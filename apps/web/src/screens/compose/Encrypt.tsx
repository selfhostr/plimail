// The PGP switch of the footer of Écrire, left of the bin: on, the message goes encrypted when Envoyer is pressed.
// It cannot be turned on while a recipient has no known key (or there is no recipient yet), and says why. Once on,
// it stays on even if a recipient without a key is added: the send then stops and says why, it never goes out in
// the clear behind the user's back (pgp/ComposePgp.tsx).
import { useId } from 'react';
import { Button, Tooltip, TooltipTrigger } from 'react-aria-components';
import s from './Compose.module.css';
import fm from './Formatting.module.css';
import { IconLockOpen, IconLockShut } from './icons.tsx';
import { tc } from './strings.ts';

export function EncryptToggle({
  on,
  reason,
  onChange,
}: {
  on: boolean;
  /** Why encrypting is not possible now, or null (`cannotEncrypt` of usePgpCompose). */
  reason: string | null;
  onChange: (on: boolean) => void;
}) {
  const why = useId();
  const blocked = !on && reason !== null;
  const hint = reason ?? (on ? tc.encryptOnHint : tc.encrypt);
  return (
    <>
      <TooltipTrigger delay={300} closeDelay={0}>
        <Button
          className={`${s.iconBtn} ${s.lock}`}
          aria-label={tc.encrypt}
          aria-pressed={on}
          aria-disabled={blocked || undefined}
          aria-describedby={reason ? why : undefined}
          onPress={() => {
            if (!blocked) onChange(!on);
          }}
        >
          {on ? <IconLockShut /> : <IconLockOpen />}
        </Button>
        <Tooltip placement="top" offset={6} className={fm.tip}>
          {hint}
        </Tooltip>
      </TooltipTrigger>
      {reason ? (
        <span id={why} hidden>
          {reason}
        </span>
      ) : null}
    </>
  );
}
