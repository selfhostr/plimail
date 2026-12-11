// « … » at the right of the foot of Écrire: what is set once per message rather than used while writing. PGP first
// (encrypt, sign), then the reply templates, then the priority and the read receipt, all kept in the draft.
//
// Encrypting cannot be turned on while a recipient has no known key (or there is no recipient yet), and says why.
// Once on, it stays on even if a recipient without a key is added: the send then stops and says why, it never goes
// out in the clear behind the user's back (pgp/ComposePgp.tsx). While it is on, the foot shows it (`EncryptedMark`).
import { useId, useState } from 'react';
import { Button, Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { pgp } from '../../pgp/strings.ts';
import { InfoTip } from '../../settings/kit/InfoTip.tsx';
import { useTemplates } from '../../settings/signatures/templates.ts';
import s from './Compose.module.css';
import type { Priority } from './draft.ts';
import { Tip } from './Formatting.tsx';
import { IconCheck, IconLockOpen, IconLockShut, IconMore, IconTemplate } from './icons.tsx';
import { tc } from './strings.ts';

const levels: { value: Priority; label: string }[] = [
  { value: 'high', label: tc.priorityHigh },
  { value: 'normal', label: tc.priorityNormal },
  { value: 'low', label: tc.priorityLow },
];

export function OptionsButton({
  priority,
  readReceipt,
  sign,
  encrypt,
  cannotEncrypt,
  onChange,
  onSign,
  onEncrypt,
  onTemplate,
}: {
  priority: Priority;
  readReceipt: boolean;
  sign: boolean;
  encrypt: boolean;
  /** Why encrypting is not possible now, or null (`cannotEncrypt` of usePgpCompose). */
  cannotEncrypt: string | null;
  onChange: (patch: { priority?: Priority; readReceipt?: boolean }) => void;
  onSign: (on: boolean) => void;
  onEncrypt: (on: boolean) => void;
  /** Puts the html of a reply template where the caret is. */
  onTemplate: (html: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const { list } = useTemplates();
  const why = useId();
  const blocked = !encrypt && cannotEncrypt !== null;
  const active = priority !== 'normal' || readReceipt || sign || encrypt;
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <Tip label={tc.options}>
        <Button className={s.iconBtn} aria-label={tc.options} data-active={active || undefined}>
          <IconMore />
        </Button>
      </Tip>
      <Popover placement="top end" className={`${s.popover} ${s.optionsPop}`} offset={6}>
        <Dialog className={s.dialog} aria-label={tc.options}>
          <div className={s.menuList}>
            <Button
              className={`${s.menuItem} ${s.optionItem} ${s.lock}`}
              aria-pressed={encrypt}
              aria-disabled={blocked || undefined}
              aria-describedby={cannotEncrypt || encrypt ? why : undefined}
              onPress={() => {
                if (!blocked) onEncrypt(!encrypt);
              }}
            >
              {encrypt ? <IconLockShut /> : <IconLockOpen />}
              <span className={s.grow}>{tc.encrypt}</span>
              {encrypt ? <IconCheck /> : null}
            </Button>
            {cannotEncrypt || encrypt ? (
              <p id={why} className={s.optionNote}>
                {cannotEncrypt ?? tc.encryptOnHint}
              </p>
            ) : null}
            <div className={s.optionRow}>
              <Button
                className={`${s.menuItem} ${s.optionItem}`}
                aria-pressed={sign}
                onPress={() => onSign(!sign)}
              >
                <span className={s.grow}>{pgp.compose.sign}</span>
                {sign ? <IconCheck /> : null}
              </Button>
              <InfoTip>{pgp.compose.signInfo}</InfoTip>
            </div>
          </div>

          <h3 className={s.popTitle}>{tc.templates}</h3>
          {list.length === 0 ? (
            <p className={s.optionNote}>{tc.noTemplates}</p>
          ) : (
            <div className={s.menuList}>
              {list.map((tpl) => (
                <Button
                  key={tpl.id}
                  className={`${s.menuItem} ${s.optionItem}`}
                  onPress={() => {
                    onTemplate(tpl.html);
                    setOpen(false);
                  }}
                >
                  <IconTemplate />
                  <span className={s.grow}>{tpl.name}</span>
                </Button>
              ))}
            </div>
          )}

          <h3 className={s.popTitle}>{tc.priorityTitle}</h3>
          <div className={s.priorityRow}>
            {levels.map((l) => (
              <Button
                key={l.value}
                className={s.menuItem}
                aria-pressed={priority === l.value}
                onPress={() => onChange({ priority: l.value })}
              >
                {l.label}
              </Button>
            ))}
          </div>
          <div className={s.optionRow}>
            <Button
              className={`${s.menuItem} ${s.optionItem}`}
              aria-pressed={readReceipt}
              onPress={() => onChange({ readReceipt: !readReceipt })}
            >
              <span className={s.grow}>{tc.readReceipt}</span>
              {readReceipt ? <IconCheck /> : null}
            </Button>
            <InfoTip>{tc.readReceiptInfo}</InfoTip>
          </div>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

/** In the foot while encrypting is on: the message will not leave in the clear. */
export function EncryptedMark({ id }: { id: string }) {
  return (
    <span className={s.encrypted} id={id}>
      <IconLockShut />
      <span className={s.encryptedText}>{tc.encrypted}</span>
    </span>
  );
}
