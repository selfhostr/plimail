// "Modèles": the reply templates of Réglages > Signatures, inserted where the cursor is.
import { useState } from 'react';
import { Button, Dialog, DialogTrigger, Heading, Popover } from 'react-aria-components';
import { useTemplates } from '../../settings/signatures/templates.ts';
import s from './Compose.module.css';
import { IconTemplate } from './icons.tsx';
import { tc } from './strings.ts';

export function TemplatesButton({ onInsert }: { onInsert: (html: string) => void }) {
  const { list } = useTemplates();
  const [open, setOpen] = useState(false);
  return (
    <DialogTrigger isOpen={open} onOpenChange={setOpen}>
      <Button className={s.iconBtn} aria-label={tc.templates}>
        <IconTemplate />
      </Button>
      <Popover placement="top end" className={s.popover} offset={6}>
        <Dialog className={s.dialog} aria-label={tc.templates}>
          <Heading slot="title" className={s.popTitle}>
            {tc.templates}
          </Heading>
          {list.length === 0 ? (
            <p className={s.popTitle}>{tc.noTemplates}</p>
          ) : (
            <div className={s.menuList}>
              {list.map((tpl) => (
                <Button
                  key={tpl.id}
                  className={s.menuItem}
                  onPress={() => {
                    onInsert(tpl.html);
                    setOpen(false);
                  }}
                >
                  {tpl.name}
                </Button>
              ))}
            </div>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
