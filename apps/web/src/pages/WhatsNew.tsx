// The panel shown once after an update: the web version is compared with the one last seen on this browser.
// A first visit records the version silently; there is nothing to announce yet.
import { Button, IconButton, IconClose } from '@plimail/ui';
import { useEffect } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import k from '../help/ShortcutsHelp.module.css';
import { closeLayer, showLayer, useLayer } from '../palette/openState.ts';
import { news } from './changelog.ts';
import s from './Pages.module.css';
import { p } from './strings.ts';
import { SEEN_KEY, WEB_VERSION } from './version.ts';

function read(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}
function write(v: string) {
  try {
    localStorage.setItem(SEEN_KEY, v);
  } catch {
    // Storage off: the panel then shows on every start, which is the lesser evil.
  }
}

export function WhatsNew() {
  const open = useLayer() === 'whatsnew';
  useEffect(() => {
    const seen = read();
    if (seen === null) write(WEB_VERSION);
    else if (seen !== WEB_VERSION) showLayer('whatsnew');
  }, []);
  useEffect(() => {
    if (open) write(WEB_VERSION);
  }, [open]);
  return (
    <ModalOverlay
      className={k.overlay}
      isOpen={open}
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) closeLayer();
      }}
    >
      <Modal className={k.modal}>
        <Dialog className={k.dialog} aria-labelledby="news-title">
          <div className={k.head}>
            <Heading slot="title" id="news-title" className={k.title}>
              {p.news.title}
            </Heading>
            <IconButton size="sm" aria-label={p.news.closeLabel} icon={<IconClose />} onPress={closeLayer} />
          </div>
          <p className={s.hint}>{p.news.intro(WEB_VERSION)}</p>
          <ul
            style={{
              margin: 0,
              padding: 0,
              listStyle: 'none',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-6)',
            }}
          >
            {news().map((n) => (
              <li key={n.title}>
                <h3 className={s.text} style={{ margin: 0, fontWeight: 'var(--fw-semibold)' }}>
                  {n.title}
                </h3>
                <p className={s.hint}>{n.text}</p>
              </li>
            ))}
          </ul>
          <Button variant="primary" onPress={closeLayer}>
            {p.news.close}
          </Button>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
