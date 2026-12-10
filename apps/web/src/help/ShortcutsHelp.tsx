// `?`: the keyboard shortcuts of the open screen and of the whole app, from shortcuts/registry.ts. The key is off when the Raccourcis setting is.
import { IconButton, IconClose } from '@plimail/ui';
import { useRouterState } from '@tanstack/react-router';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { closeLayer, useLayer } from '../palette/openState.ts';
import { keyName } from '../shortcuts/copy.ts';
import { isMac } from '../shortcuts/platform.ts';
import { allDefs, defsFor, type Scope, scopeOf } from '../shortcuts/registry.ts';
import { t } from '../strings.ts';
import s from './ShortcutsHelp.module.css';

const mac = isMac();

/** A key of the registry as the OS writes it: ⌘ ⇧ ⌫ ↩ on a Mac, Ctrl Maj Suppr Entrée elsewhere. */
export function osKey(key: string, onMac = mac): string {
  if (key === 'mod') return onMac ? '⌘' : 'Ctrl';
  if (!onMac) return keyName(key);
  return key === 'Maj' ? '⇧' : key === 'Suppr' ? '⌫' : key === 'Entrée' ? '↩' : keyName(key);
}

const isModifier = (key: string): boolean =>
  key === '⌘' || key === 'Ctrl' || key === '⇧' || key === keyName('Maj');

export type Group = { scope: Scope; title: string; rows: { id: string; label: string; keys: string[][] }[] };

/** The shortcuts of the screen that is open, then the ones that hold everywhere: read from the registry. */
export function shortcutRows(scope: Scope | 'all'): Group[] {
  return (scope === 'all' ? allDefs() : defsFor(scope)).map((g) => ({
    scope: g.scope,
    title: t.help.groups[g.scope],
    rows: g.defs.map((d) => ({
      id: d.id,
      label: d.label,
      keys: d.keys.map((seq) => seq.map((key) => osKey(key))),
    })),
  }));
}

export function ShortcutsHelp() {
  const open = useLayer() === 'help';
  const scope = scopeOf(useRouterState({ select: (st) => st.location.pathname }));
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
          {shortcutRows(scope).map((g) => (
            <section key={g.scope} aria-label={g.title} className={s.group}>
              <h3 className={s.groupTitle}>{g.title}</h3>
              <dl className={s.rows}>
                {g.rows.map((r) => (
                  <div key={r.id} className={s.row}>
                    <dt className={s.label}>{r.label}</dt>
                    <dd className={s.keys}>
                      {r.keys.map((seq, i) => (
                        <span key={seq.join('+')} className={s.alt}>
                          {i > 0 && <span className={s.or}>{t.help.or}</span>}
                          {seq.map((key, n) => (
                            <span key={key} className={s.alt}>
                              {n > 0 && !isModifier(seq[n - 1] as string) && (
                                <span className={s.or}>{t.help.followedBy}</span>
                              )}
                              <kbd className={s.kbd}>{key}</kbd>
                            </span>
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
