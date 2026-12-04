// "Envoyer": the big button sends now; its chevron opens, above it, what else can be done with the message: send it
// later (a few times offered, or one chosen) or send it encrypted.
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
  Text,
  TextField,
} from 'react-aria-components';
import { t } from '../../strings.ts';
import { IconLock } from '../mail/safety/icons.tsx';
import s from './Compose.module.css';
import { IconChevronDown, IconChevronRight, IconClock } from './icons.tsx';
import { inOneHour, localInput, nextMondayMorning, tomorrowMorning } from './Schedule.tsx';

export type SendEncrypted = {
  /** Why it cannot be chosen now (a recipient has no key yet...), or null. */
  reason: string | null;
};

export function SendButton({
  busy,
  encrypted,
  onSchedule,
  onEncrypted,
}: {
  busy: boolean;
  encrypted: SendEncrypted;
  onSchedule: (at: Date) => void;
  onEncrypted: () => void;
}) {
  const [custom, setCustom] = useState<string | null>(null);
  const customDate = custom ? new Date(custom) : null;
  const customOk = !!customDate && !Number.isNaN(customDate.getTime()) && customDate.getTime() > Date.now();

  const act = (key: React.Key) => {
    const now = new Date();
    if (key === 'hour') onSchedule(inOneHour(now));
    else if (key === 'tomorrow') onSchedule(tomorrowMorning(now));
    else if (key === 'monday') onSchedule(nextMondayMorning(now));
    else if (key === 'pick') setCustom(localInput(tomorrowMorning(now)));
    else if (key === 'encrypted') onEncrypted();
  };

  return (
    <>
      <div className={s.sendSplit}>
        <button type="submit" className={s.send} disabled={busy}>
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
                    <MenuItem id="tomorrow" className={s.menuItem} textValue={t.composer.tomorrowMorning}>
                      {t.composer.tomorrowMorning}
                    </MenuItem>
                    <MenuItem id="monday" className={s.menuItem} textValue={t.composer.mondayMorning}>
                      {t.composer.mondayMorning}
                    </MenuItem>
                    <MenuItem id="pick" className={s.menuItem} textValue={t.composer.pickDate}>
                      {t.composer.pickDate}
                    </MenuItem>
                  </Menu>
                </Popover>
              </SubmenuTrigger>
              <MenuItem
                id="encrypted"
                className={`${s.menuItem} ${s.popItem}`}
                textValue={t.composer.sendEncrypted}
                isDisabled={encrypted.reason !== null}
              >
                <IconLock />
                <span className={s.grow}>
                  <span>{t.composer.sendEncrypted}</span>
                  {encrypted.reason ? (
                    <Text slot="description" className={s.menuHint}>
                      {encrypted.reason}
                    </Text>
                  ) : null}
                </span>
              </MenuItem>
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
