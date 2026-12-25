// "Envoyer": the big button sends now; its chevron opens, above it, what else can be done with the message: send it
// later (a few times offered, or one chosen). Encrypting is in « … » (Options.tsx); while it is on, the button is
// described by the mark of the foot that says so.
import { useState } from 'react';
import {
  Button,
  Dialog,
  Heading,
  Input,
  Label,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover,
  SubmenuTrigger,
  TextField,
} from 'react-aria-components';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { IconChevronDown, IconChevronRight, IconClock } from './icons.tsx';
import { clockOf, inOneHour, localInput, nextMondayMorning, tomorrowMorning } from './Schedule.tsx';
import { tc } from './strings.ts';

export function SendButton({
  busy,
  describedBy,
  onSchedule,
}: {
  busy: boolean;
  /** The id of what the send will be beyond itself (encrypted). */
  describedBy?: string | undefined;
  /** `rel`: a choice of the menu, which means « in one hour » whatever the hour is when it is made again. */
  onSchedule: (at: Date, rel?: 'hour' | 'tomorrow' | 'monday') => void;
}) {
  const [custom, setCustom] = useState<string | null>(null);
  const customDate = custom ? new Date(custom) : null;
  const customOk = !!customDate && !Number.isNaN(customDate.getTime()) && customDate.getTime() > Date.now();

  // The quick choices say the hour they send at, as the interface's language writes it.
  const now = new Date();
  const tomorrow = tc.laterTomorrow(clockOf(tomorrowMorning(now)));
  const monday = tc.laterMonday(clockOf(nextMondayMorning(now)));

  const act = (key: React.Key) => {
    const now = new Date();
    if (key === 'hour') onSchedule(inOneHour(now), 'hour');
    else if (key === 'tomorrow') onSchedule(tomorrowMorning(now), 'tomorrow');
    else if (key === 'monday') onSchedule(nextMondayMorning(now), 'monday');
    else if (key === 'pick') setCustom(localInput(tomorrowMorning(now)));
  };

  return (
    <>
      <div className={s.sendSplit}>
        <button type="submit" className={s.send} disabled={busy} aria-describedby={describedBy}>
          {t.composer.send}
        </button>
        <MenuTrigger>
          <Button className={s.sendMore} aria-label={t.composer.sendOptions} isDisabled={busy}>
            <IconChevronDown />
          </Button>
          <Popover placement="top end" offset={6} className={s.popover}>
            <Menu className={s.menu} aria-label={t.composer.sendOptions} onAction={act}>
              <SubmenuTrigger>
                <MenuItem
                  id="later"
                  className={`${s.menuItem} ${s.popItem}`}
                  textValue={t.composer.sendLater}
                >
                  <IconClock />
                  <span className={s.grow}>{t.composer.sendLater}</span>
                  <IconChevronRight />
                </MenuItem>
                <Popover placement="start top" offset={4} className={s.popover}>
                  <Menu className={s.menu} aria-label={t.composer.sendLater} onAction={act}>
                    <MenuItem id="hour" className={s.menuItem} textValue={t.composer.inOneHour}>
                      {t.composer.inOneHour}
                    </MenuItem>
                    <MenuItem id="tomorrow" className={s.menuItem} textValue={tomorrow}>
                      {tomorrow}
                    </MenuItem>
                    <MenuItem id="monday" className={s.menuItem} textValue={monday}>
                      {monday}
                    </MenuItem>
                    <MenuItem id="pick" className={s.menuItem} textValue={t.composer.pickDate}>
                      {t.composer.pickDate}
                    </MenuItem>
                  </Menu>
                </Popover>
              </SubmenuTrigger>
            </Menu>
          </Popover>
        </MenuTrigger>
      </div>

      <ModalOverlay
        isOpen={custom !== null}
        onOpenChange={(open) => {
          if (!open) setCustom(null);
        }}
        isDismissable
        className={s.overlay}
      >
        <Modal className={s.modal}>
          <Dialog className={s.dialog}>
            <Heading slot="title" className={s.dialogTitle}>
              {t.composer.scheduleLabel}
            </Heading>
            <form
              className={s.scheduleForm}
              onSubmit={(e) => {
                e.preventDefault();
                if (customOk && customDate) {
                  setCustom(null);
                  onSchedule(customDate);
                }
              }}
            >
              <TextField className={s.timeField} value={custom ?? ''} onChange={setCustom}>
                <Label className="sr-only">{t.composer.pickTime}</Label>
                <Input type="datetime-local" className={s.popInput} autoFocus />
              </TextField>
              <div className={s.dialogActions}>
                <Button className={s.textBtn} onPress={() => setCustom(null)}>
                  {t.composer.cancel}
                </Button>
                <Button type="submit" className={s.primaryBtn} isDisabled={!customOk}>
                  {t.composer.schedule}
                </Button>
              </div>
            </form>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  );
}
