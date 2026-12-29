// Réglages > Courrier > Ranger les promotions à part: one switch per account (specs/api/promotions.md), what was noted or
// filed, and the senders remembered either way.
import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import { accountColor } from '../../accounts/palette.ts';
import { api, useAccounts } from '../../app/api.ts';
import { refreshMail, refusalText } from '../../screens/promotions/correct.ts';
import { MailList } from '../../screens/promotions/MailList.tsx';
import s from '../../screens/promotions/Promotions.module.css';
import { RecentDialog } from '../../screens/promotions/RecentDialog.tsx';
import { run, runKey, useRuns } from '../../screens/promotions/runs.ts';
import {
  PROMOTIONS_KEY,
  type PromotionsAccount,
  type PromotionsState,
  usePromotions,
} from '../../screens/promotions/state.ts';
import { pm } from '../../screens/promotions/strings.ts';
import { Toggle } from '../Controls.tsx';
import {
  Empty,
  ErrorText,
  Group,
  List,
  Loading,
  Manage,
  Panel,
  Row,
  Swatch,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { usePatchPreferences } from '../prefs.ts';

/** The row of the « Tri et réponse automatiques » group. */
export function PromotionsSetting() {
  const state = usePromotions();
  const accounts = useAccounts().data ?? [];
  // A server without the routes offers no setting.
  if (state.isError && !state.data) return null;
  const on = accounts.filter((a) =>
    state.data?.accounts.some((p) => p.accountId === a.id && p.mode === 'on'),
  );
  return (
    <Manage
      label={pm.setting}
      hint={state.data ? (on.length ? on.map((a) => a.name).join(', ') : pm.off) : undefined}
    >
      <Accounts />
      <Senders />
    </Manage>
  );
}

function Accounts() {
  const state = usePromotions();
  const accounts = useAccounts().data ?? [];
  /** The account just turned on: its recent mail is asked about. */
  const [asking, setAsking] = useState<string | null>(null);
  const stopAsking = useCallback(() => setAsking(null), []);
  return (
    <Group title={pm.accounts} bare>
      <Row label={<span>{pm.intro}</span>} />
      {state.isPending ? (
        <Loading />
      ) : (
        accounts.map((a) => {
          const p = state.data?.accounts.find((x) => x.accountId === a.id);
          return p ? (
            <AccountRow key={a.id} name={a.name} color={accountColor(a)} account={p} onOn={setAsking} />
          ) : null;
        })
      )}
      {asking ? <RecentDialog accountIds={[asking]} onClose={stopAsking} /> : null}
    </Group>
  );
}

function AccountRow({
  name,
  color,
  account,
  onOn,
}: {
  name: string;
  color: string;
  account: PromotionsAccount;
  onOn: (accountId: string) => void;
}) {
  const qc = useQueryClient();
  const runs = useRuns();
  const back = runs.get(runKey('back', account.accountId));
  const [seeing, setSeeing] = useState(false);
  const patch = usePatchPreferences();
  const setMode = useMutation({
    mutationFn: (mode: PromotionsAccount['mode']) =>
      api.call(route('promotions.setMode'), { params: { accountId: account.accountId }, body: { mode } }),
    onSuccess: async (res, mode) => {
      qc.setQueryData<PromotionsState>(
        PROMOTIONS_KEY,
        (old) =>
          old && {
            ...old,
            accounts: old.accounts.map((x) => (x.accountId === account.accountId ? res.account : x)),
          },
      );
      if (mode === 'on' && account.mode !== 'on') onOn(account.accountId);
      // Someone who turned it on here knows about it: the offer above the inbox is never made afterwards.
      if (mode !== 'off') patch.mutate({ promotionsOffered: true });
      await refreshMail(qc);
    },
  });
  const { mode, available } = account;
  const reason = available ? undefined : pm.reasons[account.reason ?? 'jmap'];
  const hint = setMode.isError ? (
    <ErrorText>{refusalText(setMode.error)}</ErrorText>
  ) : back ? (
    <span role="status">
      {back.error ?? (back.busy ? pm.putting(back.done, back.total) : pm.putDone(back.done))}
      {!back.busy && back.left > 0 ? ` ${pm.putLeft(back.left)}` : null}
    </span>
  ) : (
    (reason ??
    (mode === 'trial' ? (
      pm.trying(account.trial)
    ) : account.folderMissing ? (
      pm.folderMissing
    ) : mode !== 'off' ? undefined : account.filed > 0 ? (
      pm.putBackAsk(account.filed)
    ) : account.folder && account.total > 0 ? (
      pm.byProvider
    ) : (
      <AriaButton
        className={s.try}
        aria-label={`${pm.tryIt} : ${name}`}
        isDisabled={setMode.isPending}
        onPress={() => setMode.mutate('trial')}
      >
        {pm.tryIt}
      </AriaButton>
    )))
  );
  return (
    <Row label={name} lead={<Swatch color={color} />} hint={hint}>
      {available && mode === 'off' && account.filed > 0 && !back?.busy ? (
        <TextButton onPress={() => void run(qc, 'back', account.accountId, account.filed)}>
          {pm.putBack}
        </TextButton>
      ) : null}
      {mode === 'trial' ? (
        <>
          {account.trial > 0 ? <TextButton onPress={() => setSeeing(true)}>{pm.see}</TextButton> : null}
          <TextButton onPress={() => setMode.mutate('off')}>{pm.stopTrial}</TextButton>
        </>
      ) : null}
      {account.folderMissing ? (
        <TextButton onPress={() => setMode.mutate('on')}>{pm.recreate}</TextButton>
      ) : null}
      <Toggle
        aria-label={`${pm.setting} : ${name}`}
        checked={mode === 'on'}
        disabled={!available || setMode.isPending || !!back?.busy}
        onChange={(next) => setMode.mutate(next ? 'on' : 'off')}
      />
      {seeing ? <Trial accountId={account.accountId} onClose={() => setSeeing(false)} /> : null}
    </Row>
  );
}

function Trial({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const trial = useQuery({
    queryKey: ['promotions.trial', accountId],
    queryFn: ({ signal }) => api.call(route('promotions.trial'), { params: { accountId } }, { signal }),
    staleTime: 0,
  });
  return (
    <Panel open title={pm.trialTitle} onClose={onClose}>
      {trial.isPending ? (
        <Loading />
      ) : trial.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : (
        <MailList messages={trial.data.messages} label={pm.trialTitle} />
      )}
    </Panel>
  );
}

const SENDERS_KEY = ['promotions.senders'] as const;

function Senders() {
  const senders = useQuery({
    queryKey: SENDERS_KEY,
    queryFn: ({ signal }) => api.call(route('promotions.senders'), {}, { signal }),
  });
  return (
    <Group title={pm.senders} bare>
      {senders.isError ? <ErrorText>{k.loadError}</ErrorText> : null}
      {(['inbox', 'promotions'] as const).map((place) => {
        const list = (senders.data?.senders ?? []).filter((x) => x.place === place);
        const label = place === 'inbox' ? pm.alwaysInbox : pm.alwaysPromotions;
        const some = list.slice(0, 3).map((x) => x.address);
        return (
          <Manage
            key={place}
            label={label}
            button={pm.manage}
            hint={
              senders.data
                ? some.length
                  ? some.join(', ') + (list.length > 3 ? '…' : '')
                  : pm.none
                : undefined
            }
          >
            <SenderList label={label} addresses={list.map((x) => x.address)} />
          </Manage>
        );
      })}
    </Group>
  );
}

function SenderList({ label, addresses }: { label: string; addresses: string[] }) {
  const qc = useQueryClient();
  const forget = useMutation({
    mutationFn: (address: string) => api.call(route('promotions.forgetSender'), { params: { address } }),
    onSettled: () => qc.invalidateQueries({ queryKey: SENDERS_KEY }),
  });
  return (
    <Group title={label} bare>
      {forget.isError ? <ErrorText>{refusalText(forget.error)}</ErrorText> : null}
      {addresses.length === 0 ? (
        <Empty>{pm.none}</Empty>
      ) : (
        <List label={label}>
          {addresses.map((address) => (
            <li key={address}>
              <Row label={address}>
                <TextButton aria-label={pm.removeLabel(address)} onPress={() => forget.mutate(address)}>
                  {pm.remove}
                </TextButton>
              </Row>
            </li>
          ))}
        </List>
      )}
    </Group>
  );
}
