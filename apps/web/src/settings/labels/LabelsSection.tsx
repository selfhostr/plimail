// Settings > Mail > Étiquettes: create, rename, recolour and delete the labels. Putting them on mail is done
// from the mail screen (the « Étiquettes » menu, the selection bar).
import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { labelsKey, type MailLabel, useLabels } from '../../screens/mail/labels/labels.ts';
import { lb } from '../../screens/mail/labels/strings.ts';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Grid,
  Group,
  List,
  Loading,
  Note,
  Row,
  RowMenu,
  Swatch,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { LabelFormDialog } from './LabelFormDialog.tsx';

type Dialog =
  | { kind: 'new' }
  | { kind: 'edit'; label: MailLabel }
  | { kind: 'delete'; label: MailLabel }
  | null;

export function LabelsSection() {
  const labels = useLabels();
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  return (
    <>
      <Grid>
        <Group
          title={lb.settings.group}
          info={lb.settings.intro}
          action={<TextButton onPress={() => setDialog({ kind: 'new' })}>{lb.settings.new}</TextButton>}
        >
          {labels.isPending ? (
            <Loading />
          ) : labels.isError ? (
            <ErrorText>{k.loadError}</ErrorText>
          ) : labels.data.length === 0 ? (
            <Empty>{lb.settings.empty}</Empty>
          ) : (
            <List label={lb.settings.list}>
              {labels.data.map((label) => (
                <li key={label.id}>
                  <Row label={label.name} lead={<Swatch color={label.color} />}>
                    <RowMenu
                      label={lb.settings.menu(label.name)}
                      actions={[
                        {
                          id: 'edit',
                          label: lb.settings.edit,
                          onAction: () => setDialog({ kind: 'edit', label }),
                        },
                        {
                          id: 'remove',
                          label: lb.settings.remove,
                          danger: true,
                          onAction: () => setDialog({ kind: 'delete', label }),
                        },
                      ]}
                    />
                  </Row>
                </li>
              ))}
            </List>
          )}
        </Group>
        <Note>{lb.settings.note}</Note>
      </Grid>
      {dialog?.kind === 'new' && <LabelFormDialog key="new" onClose={close} />}
      {dialog?.kind === 'edit' && (
        <LabelFormDialog key={dialog.label.id} label={dialog.label} onClose={close} />
      )}
      {dialog?.kind === 'delete' && <DeleteDialog label={dialog.label} onClose={close} />}
    </>
  );
}

function DeleteDialog({ label, onClose }: { label: MailLabel; onClose: () => void }) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: () => api.call(route('labels.delete'), { params: { id: label.id } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: labelsKey });
      await qc.invalidateQueries({ queryKey: ['mail.listMessages'] });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open
      title={lb.settings.deleteTitle(label.name)}
      body={lb.settings.deleteBody}
      confirmLabel={lb.settings.deleteConfirm}
      pending={del.isPending}
      error={del.isError ? k.saveError : null}
      onConfirm={() => del.mutate()}
      onCancel={onClose}
    />
  );
}
