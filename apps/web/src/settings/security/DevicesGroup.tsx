import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { ConfirmDialog, Empty, ErrorText, Group, List, Loading, Row, RowMenu, Status } from '../kit/Kit.tsx';
import { ago, k } from '../kit/strings.ts';
import { statusOf } from './errors.ts';
import { sec } from './strings.ts';

const t = sec.devices;

type DeviceItem = {
  id: string;
  name: string;
  platform: string;
  createdAt: string;
  lastUsedAt: string | null;
  lastIp: string | null;
  current: boolean;
};

function RevokeDialog({ device, onClose }: { device: DeviceItem; onClose: () => void }) {
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api.call(route('auth.revokeDevice'), { params: { id: device.id } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['auth.listDevices'] });
      onClose();
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: ['auth.listDevices'] }),
  });
  return (
    <ConfirmDialog
      open
      title={t.revokeTitle(device.name)}
      body={t.revokeBody}
      confirmLabel={t.revoke}
      pending={revoke.isPending}
      error={!revoke.isError ? null : statusOf(revoke.error) === 404 ? t.gone : t.error}
      onConfirm={() => revoke.mutate()}
      onCancel={onClose}
    />
  );
}

/** The native apps signed in with a device token: name, platform, last use, and « Déconnecter ». */
export function DevicesGroup() {
  const list = useQuery({
    queryKey: ['auth.listDevices'],
    queryFn: ({ signal }) => api.call(route('auth.listDevices'), {}, { signal }),
    retry: false,
  });
  const [target, setTarget] = useState<DeviceItem | null>(null);
  const devices = list.data?.devices ?? [];
  return (
    <Group title={t.title} hint={t.hint} wide>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : devices.length === 0 ? (
        <Empty>{t.empty}</Empty>
      ) : (
        <List label={t.listLabel}>
          {devices.map((d) => (
            <li key={d.id}>
              <Row
                label={d.name}
                hint={[
                  t.platforms[d.platform] ?? d.platform,
                  d.lastIp,
                  d.lastUsedAt ? t.lastUsed(ago(d.lastUsedAt) ?? '') : t.neverUsed,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              >
                {d.current ? (
                  <Status tone="ok">{t.current}</Status>
                ) : (
                  <RowMenu
                    label={k.more(d.name)}
                    actions={[{ id: 'revoke', label: t.revoke, danger: true, onAction: () => setTarget(d) }]}
                  />
                )}
              </Row>
            </li>
          ))}
        </List>
      )}
      {target && <RevokeDialog device={target} onClose={() => setTarget(null)} />}
    </Group>
  );
}
