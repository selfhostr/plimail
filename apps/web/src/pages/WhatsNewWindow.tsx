// The panel WhatsNew.tsx shows after an update.
import { Button, IconButton, IconClose } from '@plimail/ui';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import k from '../help/ShortcutsHelp.module.css';
import { closeLayer } from '../palette/openState.ts';
import { news } from './changelog.ts';
import s from './Pages.module.css';
import { p } from './strings.ts';
import { WEB_VERSION } from './version.ts';

export function WhatsNewWindow({ isOpen }: { isOpen: boolean }) {
  return (
    <ModalOverlay
      className={k.overlay}
      isOpen={isOpen}
      isDismissable
      onOpenChange={(open) => {
        if (!open) closeLayer();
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
