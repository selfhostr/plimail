// "Plus tard": scheduled send (`mailSend.createScheduled`) at a preset time or a chosen one.
import { useState } from 'react';
import {
  Button,
  Dialog,
  DialogTrigger,
  Heading,
  Input,
  Label,
  Popover,
  TextField,
} from 'react-aria-components';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { IconClock } from './icons.tsx';

/** Tomorrow at 08:00 local time. */
export function tomorrowMorning(now: Date): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d;
}

/** The next Monday (never today) at 08:00 local time. */
export function nextMondayMorning(now: Date): Date {
  const d = new Date(now);
  const days = (8 - d.getDay()) % 7 || 7;
  d.setDate(d.getDate() + days);
  d.setHours(8, 0, 0, 0);
  return d;
}

/** `datetime-local` value in local time. */
function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ScheduleButton({
  onSchedule,
  isDisabled,
}: {
  onSchedule: (at: Date) => void;
  isDisabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const pick = (at: Date) => {
    setOpen(false);
    onSchedule(at);
  };
  const customDate = custom ? new Date(custom) : null;
  const customOk = !!customDate && !Number.isNaN(customDate.getTime()) && customDate.getTime() > Date.now();
  return (
    <DialogTrigger
      isOpen={open}
      onOpenChange={(next) => {
        if (next) setCustom(localInput(tomorrowMorning(new Date())));
        setOpen(next);
      }}
    >
      <Button className={s.textBtn} aria-label={t.composer.laterLabel} isDisabled={isDisabled}>
        <IconClock />
        {t.composer.later}
      </Button>
      <Popover placement="top end" className={s.popover} offset={6}>
        <Dialog className={s.dialog}>
          <Heading slot="title" className={s.popTitle}>
            {t.composer.scheduleLabel}
          </Heading>
          <div className={s.menuList}>
            <Button className={s.menuItem} onPress={() => pick(tomorrowMorning(new Date()))}>
              {t.composer.tomorrowMorning}
            </Button>
            <Button className={s.menuItem} onPress={() => pick(nextMondayMorning(new Date()))}>
              {t.composer.mondayMorning}
            </Button>
          </div>
          <form
            className={s.linkForm}
            onSubmit={(e) => {
              e.preventDefault();
              if (customOk && customDate) pick(customDate);
            }}
          >
            <TextField className={s.timeField} value={custom} onChange={setCustom}>
              <Label className="sr-only">{t.composer.pickTime}</Label>
              <Input type="datetime-local" className={s.popInput} />
            </TextField>
            <Button type="submit" className={s.textBtn} isDisabled={!customOk}>
              {t.composer.schedule}
            </Button>
          </form>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
