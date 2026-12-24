import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { swissLocale } from '../../shell/swissLocale.ts';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Group,
  List,
  Loading,
  Row,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { rt } from './strings.ts';

type Entry = { id: string; email_address: string; created_at: string };

export function BlockList() {
  const entries = useQuery({
    queryKey: ['blockList.list'],
    queryFn: ({ signal }) => api.call(route('blockList.list'), {}, { signal }),
  });
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Entry | null>(null);

  return (
    <Group
      title={rt.blocked}
      bare
      action={<TextButton onPress={() => setAdding(true)}>{rt.block}</TextButton>}
    >
      {entries.isPending ? (
        <Loading />
      ) : entries.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : entries.data.length === 0 ? (
        <Empty>{rt.noBlocked}</Empty>
      ) : (
        <List label={rt.blockedList}>
          {entries.data.map((e) => (
            <li key={e.id}>
              <Row
                label={e.email_address}
                hint={rt.blockedOn(new Date(e.created_at).toLocaleDateString(swissLocale()))}
              >
                <TextButton
                  danger
                  aria-label={rt.unblockLabel(e.email_address)}
                  onPress={() => setRemoving(e)}
                >
                  {rt.unblock}
                </TextButton>
              </Row>
            </li>
          ))}
        </List>
      )}
      {adding && <AddBlocked onClose={() => setAdding(false)} />}
      {removing && <RemoveBlocked entry={removing} onClose={() => setRemoving(null)} />}
    </Group>
  );
}

function AddBlocked({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [invalid, setInvalid] = useState(false);
  const add = useMutation({
    mutationFn: () => api.call(route('blockList.add'), { body: { emailAddress: email.trim() } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['blockList.list'] });
      onClose();
    },
  });
  return (
    <FormDialog
      open
      title={rt.blockTitle}
      submitLabel={rt.blockConfirm}
      pending={add.isPending}
      error={invalid ? rt.badBlockAddress : add.isError ? k.saveError : null}
      onSubmit={() => {
        if (!/^[^\s@]+@[^\s@]+$/.test(email.trim())) setInvalid(true);
        else add.mutate();
      }}
      onClose={onClose}
    >
      <Field
        label={rt.address}
        type="email"
        value={email}
        onChange={(v) => {
          setInvalid(false);
          setEmail(v);
        }}
        placeholder={rt.addressPlaceholder}
        autoFocus
      />
    </FormDialog>
  );
}

function RemoveBlocked({ entry, onClose }: { entry: Entry; onClose: () => void }) {
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.call(route('blockList.remove'), { params: { id: entry.id } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['blockList.list'] });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open
      title={rt.unblockTitle(entry.email_address)}
      body={rt.unblockBody}
      confirmLabel={rt.unblock}
      pending={remove.isPending}
      error={remove.isError ? k.saveError : null}
      onConfirm={() => remove.mutate()}
      onCancel={onClose}
    />
  );
}
