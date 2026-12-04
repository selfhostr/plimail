// "Options": the priority of the message and the request for a read receipt, both kept in the draft.
import { Button, Dialog, DialogTrigger, Heading, Popover } from 'react-aria-components';
import { pgp } from '../../pgp/strings.ts';
import { InfoTip } from '../../settings/kit/InfoTip.tsx';
import s from './Compose.module.css';
import type { Priority } from './draft.ts';
import { IconFlag } from './icons.tsx';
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
  onChange,
  onSign,
}: {
  priority: Priority;
  readReceipt: boolean;
  sign: boolean;
  onChange: (patch: { priority?: Priority; readReceipt?: boolean }) => void;
  onSign: (on: boolean) => void;
}) {
  const active = priority !== 'normal' || readReceipt || sign;
  return (
    <DialogTrigger>
      <Button className={s.iconBtn} aria-label={tc.options} data-active={active || undefined}>
        <IconFlag />
      </Button>
      <Popover placement="top end" className={s.popover} offset={6}>
        <Dialog className={s.dialog} aria-label={tc.options}>
          <Heading slot="title" className={s.popTitle}>
            {tc.priorityTitle}
          </Heading>
          <div className={s.menuList}>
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
              className={s.menuItem}
              aria-pressed={readReceipt}
              onPress={() => onChange({ readReceipt: !readReceipt })}
            >
              {tc.readReceipt}
            </Button>
            <InfoTip>{tc.readReceiptInfo}</InfoTip>
          </div>
          <div className={s.optionRow}>
            <Button className={s.menuItem} aria-pressed={sign} onPress={() => onSign(!sign)}>
              {pgp.compose.sign}
            </Button>
            <InfoTip>{pgp.compose.signInfo}</InfoTip>
          </div>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
