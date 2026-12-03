// `?`: every keyboard shortcut of the app in one window. The key is off when the Raccourcis setting is.
import { IconButton, IconClose } from '@plimail/ui';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { m as acct } from '../accounts/strings.ts';
import { closeLayer, useLayer } from '../palette/openState.ts';
import { t } from '../strings.ts';
import s from './ShortcutsHelp.module.css';

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent);

type Row = { label: string; keys: string[][] };

/** Each row: the ways to do it, each way a sequence of keys. Mirrors screens/mail/keyboard.ts and Overlays. */
export function shortcutRows(): { title: string; rows: Row[] }[] {
  const k = t.help.keys;
  return [
    {
      title: t.help.groups.list,
      rows: [
        { label: k.next, keys: [['j']] },
        { label: k.previous, keys: [['k']] },
        { label: k.open, keys: [['Entrée'], ['o']] },
        { label: k.archive, keys: [['e']] },
        { label: k.delete, keys: [['#']] },
        { label: k.star, keys: [['s']] },
      ],
    },
    {
      title: t.help.groups.everywhere,
      rows: [
        { label: k.palette, keys: [[mac ? '⌘' : 'Ctrl', 'K']] },
        { label: acct.help.goTo, keys: [[...acct.help.keys]] },
        { label: k.help, keys: [['?']] },
        { label: k.escape, keys: [['Échap']] },
      ],
    },
  ];
}

export function ShortcutsHelp() {
  const open = useLayer() === 'help';
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen={open}
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) closeLayer();
      }}
    >
      <Modal className={s.modal}>
        <Dialog className={s.dialog} aria-labelledby="shortcuts-title">
          <div className={s.head}>
            <Heading slot="title" id="shortcuts-title" className={s.title}>
              {t.help.title}
            </Heading>
            <IconButton size="sm" aria-label={t.help.close} icon={<IconClose />} onPress={closeLayer} />
          </div>
          {shortcutRows().map((g) => (
            <section key={g.title} aria-label={g.title} className={s.group}>
              <h3 className={s.groupTitle}>{g.title}</h3>
              <dl className={s.rows}>
                {g.rows.map((r) => (
                  <div key={r.label} className={s.row}>
                    <dt className={s.label}>{r.label}</dt>
                    <dd className={s.keys}>
                      {r.keys.map((seq, i) => (
                        <span key={seq.join('+')} className={s.alt}>
                          {i > 0 && <span className={s.or}>{t.help.or}</span>}
                          {seq.map((key) => (
                            <kbd key={key} className={s.kbd}>
                              {key}
                            </kbd>
                          ))}
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
