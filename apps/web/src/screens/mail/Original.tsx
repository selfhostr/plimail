// "Afficher l'original": the message's raw header block (`mail.getHeaders`), and its source as a .eml file
// (`mail.getRawMessage`).
import { buildPath, route } from '@plimail/client';
import { Button, IconButton, IconClose, IconDownload } from '@plimail/ui';
import { useQuery } from '@tanstack/react-query';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import s from './Preview.module.css';

export function OriginalDialog({ id, open, onClose }: { id: string; open: boolean; onClose: () => void }) {
  const headers = useQuery({
    queryKey: ['mail.getHeaders', { id }],
    queryFn: ({ signal }) => api.call(route('mail.getHeaders'), { params: { id } }, { signal }),
    enabled: open,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen={open}
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <Modal className={s.modal}>
        <Dialog className={s.dialog}>
          <header className={s.head}>
            <Heading slot="title" className={s.title}>
              {t.original.title}
            </Heading>
            <a className={s.download} href={buildPath(route('mail.getRawMessage').path, { id })} download>
              <IconDownload size="sm" />
              {t.original.download}
            </a>
            <IconButton aria-label={t.messages.dismiss} icon={<IconClose />} onPress={onClose} />
          </header>
          {headers.isError ? (
            <div className={s.note}>
              <p role="alert" className={s.noteError}>
                {t.original.error}
              </p>
              <Button onPress={() => void headers.refetch()}>{t.retry}</Button>
            </div>
          ) : !headers.data ? (
            <p role="status" className={s.note}>
              {t.loading}
            </p>
          ) : (
            // biome-ignore lint/a11y/noNoninteractiveTabindex: the block scrolls, so the keyboard must reach it
            <section className={s.raw} tabIndex={0} aria-label={t.original.headers}>
              <pre className={s.pre}>{headers.data.headers}</pre>
            </section>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
