import type { ReactNode } from 'react';
import { useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { type Account, useAccounts } from '../../app/api.ts';
import { InfoTip } from '../../pgp/InfoTip.tsx';
import { shortFingerprint } from '../../pgp/openpgp.ts';
import pg from '../../pgp/Pgp.module.css';
import { type OwnKey, type RingKey, useKeyMutations, useKeyring, useOwnKeys } from '../../pgp/queries.ts';
import { forgetUnlockedKey, isUnlocked } from '../../pgp/session.ts';
import { pgp } from '../../pgp/strings.ts';
import { notify } from '../../screens/mail/Notices.tsx';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Group,
  kit,
  List,
  Loading,
  Row,
  RowMenu,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { GenerateDialog, ImportDialog, LinkDialog } from './PgpDialogs.tsx';
import { download } from './pgpFiles.ts';

const t = pgp.settings;

function when(iso: string | null): string {
  return iso
    ? new Date(iso).toLocaleDateString('fr-CH', { day: 'numeric', month: 'long', year: 'numeric' })
    : '';
}

function accountName(accounts: readonly Account[] | undefined, id: string | null): string | null {
  if (!id) return null;
  const a = accounts?.find((x) => x.id === id);
  return a ? a.email_address : null;
}

function AddMenu({ onImport, onGenerate }: { onImport: () => void; onGenerate: () => void }) {
  return (
    <MenuTrigger>
      <TextButton aria-label={t.addLabel}>{t.add}</TextButton>
      <Popover placement="bottom end" offset={4}>
        <Menu
          aria-label={t.add}
          className={kit.menu}
          onAction={(key) => (key === 'import' ? onImport() : onGenerate())}
        >
          <MenuItem id="import" textValue={t.import} className={kit.menuItem}>
            {t.import}
          </MenuItem>
          <MenuItem id="generate" textValue={t.generate} className={kit.menuItem}>
            {t.generate}
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

function KeyLabel({ name, fingerprint, extra }: { name: string; fingerprint: string; extra?: ReactNode }) {
  return (
    <span className={pg.keyList}>
      <span className={pg.keyName}>{name}</span>
      <span className={pg.fp}>{shortFingerprint(fingerprint)}</span>
      {extra ? <span className={pg.meta}>{extra}</span> : null}
    </span>
  );
}

function OwnRow({
  keyRow,
  accounts,
  onLink,
  onRemove,
}: {
  keyRow: OwnKey;
  accounts: readonly Account[] | undefined;
  onLink: () => void;
  onRemove: () => void;
}) {
  const name = keyRow.emails.join(', ') || keyRow.userIds[0] || keyRow.fingerprint.slice(-16);
  const account = accountName(accounts, keyRow.accountId);
  const open = isUnlocked(keyRow.fingerprint);
  const actions = [
    {
      id: 'exportPublic',
      label: t.actions.exportPublic,
      onAction: () => download(`${keyRow.fingerprint.slice(-16)}-publique.asc`, keyRow.armoredPublic),
    },
    {
      id: 'exportPrivate',
      label: t.actions.exportPrivate,
      onAction: () => download(`${keyRow.fingerprint.slice(-16)}-privee.asc`, keyRow.armoredPrivate),
    },
    { id: 'link', label: t.actions.link, onAction: onLink },
    ...(open
      ? [{ id: 'lock', label: t.actions.lock, onAction: () => forgetUnlockedKey(keyRow.fingerprint) }]
      : []),
    { id: 'remove', label: t.actions.remove, danger: true, onAction: onRemove },
  ];
  return (
    <li>
      <Row
        label={
          <KeyLabel
            name={name}
            fingerprint={keyRow.fingerprint}
            extra={
              <>
                <span>{account ? t.account(account) : t.noAccount}</span>
                <span>{t.created(when(keyRow.keyCreatedAt ?? keyRow.createdAt))}</span>
              </>
            }
          />
        }
      >
        <span className={pg.trail}>
          {keyRow.stale ? (
            <Status tone="warn">{t.stale}</Status>
          ) : open ? (
            <Status tone="ok">{t.unlocked}</Status>
          ) : (
            <Status tone="muted">{keyRow.protection === 'login' ? t.protectedLogin : t.protected}</Status>
          )}
          <RowMenu label={t.menu(name)} actions={actions} />
        </span>
      </Row>
    </li>
  );
}

function RingRow({
  keyRow,
  onVerify,
  onRemove,
}: {
  keyRow: RingKey;
  onVerify: () => void;
  onRemove: () => void;
}) {
  const actions = [
    {
      id: 'verify',
      label: keyRow.verified ? t.actions.unverify : t.actions.verify,
      onAction: onVerify,
    },
    {
      id: 'export',
      label: t.actions.exportKey,
      onAction: () => download(`${keyRow.fingerprint.slice(-16)}.asc`, keyRow.armored),
    },
    { id: 'remove', label: t.actions.remove, danger: true, onAction: onRemove },
  ];
  return (
    <li>
      <Row
        label={
          <KeyLabel
            name={keyRow.email}
            fingerprint={keyRow.fingerprint}
            extra={<span>{t.sources[keyRow.source] ?? keyRow.source}</span>}
          />
        }
      >
        <span className={pg.trail}>
          <Status tone={keyRow.verified ? 'ok' : 'muted'}>
            {keyRow.verified ? t.verified : t.unverified}
          </Status>
          <RowMenu label={t.menu(keyRow.email)} actions={actions} />
        </span>
      </Row>
    </li>
  );
}

type Dialog =
  | { kind: 'import'; mode: 'any' | 'public' }
  | { kind: 'generate' }
  | { kind: 'link'; key: OwnKey }
  | { kind: 'removeOwn'; key: OwnKey }
  | { kind: 'removeRing'; key: RingKey }
  | null;

/** Réglages > Sécurité > PGP: the user's own OpenPGP keys, and the public keys of their correspondents. */
export function PgpGroup() {
  const own = useOwnKeys();
  const ring = useKeyring();
  const accounts = useAccounts();
  const m = useKeyMutations();
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);
  return (
    <>
      <Group
        title={t.ownTitle}
        wide
        action={
          <span className={pg.trail}>
            <InfoTip>{t.ownInfo}</InfoTip>
            <AddMenu
              onImport={() => setDialog({ kind: 'import', mode: 'any' })}
              onGenerate={() => setDialog({ kind: 'generate' })}
            />
          </span>
        }
      >
        {own.isPending ? (
          <Loading />
        ) : own.isError ? (
          <ErrorText>{t.loadError}</ErrorText>
        ) : own.data.length === 0 ? (
          <Empty>{t.ownEmpty}</Empty>
        ) : (
          <List label={t.ownList}>
            {own.data.map((key) => (
              <OwnRow
                key={key.id}
                keyRow={key}
                accounts={accounts.data}
                onLink={() => setDialog({ kind: 'link', key })}
                onRemove={() => setDialog({ kind: 'removeOwn', key })}
              />
            ))}
          </List>
        )}
      </Group>
      <Group
        title={t.ringTitle}
        wide
        action={
          <span className={pg.trail}>
            <InfoTip>{t.ringInfo}</InfoTip>
            <TextButton onPress={() => setDialog({ kind: 'import', mode: 'public' })}>
              {t.importPublic}
            </TextButton>
          </span>
        }
      >
        {ring.isPending ? (
          <Loading />
        ) : ring.isError ? (
          <ErrorText>{t.loadError}</ErrorText>
        ) : ring.data.length === 0 ? (
          <Empty>{t.ringEmpty}</Empty>
        ) : (
          <List label={t.ringList}>
            {ring.data.map((key) => (
              <RingRow
                key={key.id}
                keyRow={key}
                onVerify={() =>
                  m.setVerified.mutate(
                    { fingerprint: key.fingerprint, verified: !key.verified },
                    { onError: () => notify(t.actionError) },
                  )
                }
                onRemove={() => setDialog({ kind: 'removeRing', key })}
              />
            ))}
          </List>
        )}
      </Group>
      {dialog?.kind === 'import' && (
        <ImportDialog mode={dialog.mode} accounts={accounts.data} onClose={close} />
      )}
      {dialog?.kind === 'generate' && <GenerateDialog accounts={accounts.data} onClose={close} />}
      {dialog?.kind === 'link' && <LinkDialog keyRow={dialog.key} accounts={accounts.data} onClose={close} />}
      {dialog?.kind === 'removeOwn' && (
        <ConfirmDialog
          open
          title={pgp.removeOwn.title}
          body={pgp.removeOwn.body}
          confirmLabel={pgp.removeOwn.confirm}
          pending={m.removeKey.isPending}
          error={m.removeKey.isError ? pgp.removeOwn.error : null}
          onConfirm={() => m.removeKey.mutate(dialog.key.id, { onSuccess: close })}
          onCancel={close}
        />
      )}
      {dialog?.kind === 'removeRing' && (
        <ConfirmDialog
          open
          title={pgp.removeRing.title}
          body={pgp.removeRing.body}
          confirmLabel={pgp.removeRing.confirm}
          pending={m.removeFromKeyring.isPending}
          error={m.removeFromKeyring.isError ? pgp.removeRing.error : null}
          onConfirm={() => m.removeFromKeyring.mutate(dialog.key.fingerprint, { onSuccess: close })}
          onCancel={close}
        />
      )}
    </>
  );
}
