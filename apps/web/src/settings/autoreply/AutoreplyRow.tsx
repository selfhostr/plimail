// Réglages > Courrier > Réponse automatique, as one row for every account: on when one of them answers by itself. Turned
// on, it opens the reply to write; turned off, it stops those that answer and keeps what was written.
import { route } from '@plimail/client';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useAccounts } from '../../app/api.ts';
import { Toggle } from '../Controls.tsx';
import { ErrorText, Panel, Row, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { AutoreplySection, autoreplyKey, canReply } from './AutoreplySection.tsx';
import { at } from './strings.ts';

export function AutoreplyRow() {
  const qc = useQueryClient();
  const accounts = (useAccounts().data ?? []).filter(canReply);
  const replies = useQueries({
    queries: accounts.map((a) => ({
      queryKey: autoreplyKey(a.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.call(route('autoreply.get'), { params: { accountId: a.id } }, { signal }),
      retry: false,
    })),
  });
  const on = accounts.flatMap((account, i) => {
    const reply = replies[i]?.data;
    return reply?.enabled ? [{ account, reply }] : [];
  });
  const [open, setOpen] = useState<{ turnOn: boolean } | null>(null);
  const stop = useMutation({
    mutationFn: () =>
      Promise.all(
        on.map(async ({ account, reply }) => {
          const {
            startDate,
            endDate,
            timeZone,
            subjectMode,
            subject,
            bodyText,
            bodyHtml,
            intervalDays,
            mode,
          } = reply;
          const saved = await api.call(route('autoreply.update'), {
            params: { accountId: account.id },
            body: {
              enabled: false,
              startDate,
              endDate,
              timeZone,
              subjectMode,
              subject,
              bodyText,
              bodyHtml,
              intervalDays,
              mode,
            },
          });
          qc.setQueryData(autoreplyKey(account.id), saved);
        }),
      ),
  });
  return (
    <>
      <Row
        label={at.reply}
        hint={on.length > 0 && accounts.length > 1 ? on.map((x) => x.account.name).join(', ') : undefined}
      >
        {on.length > 0 && (
          <TextButton aria-label={`${k.edit} : ${at.reply}`} onPress={() => setOpen({ turnOn: false })}>
            {k.edit}
          </TextButton>
        )}
        <Toggle
          aria-label={at.reply}
          checked={on.length > 0}
          disabled={accounts.length === 0 || replies.some((r) => r.isPending) || stop.isPending}
          onChange={(next) => (next ? setOpen({ turnOn: true }) : stop.mutate())}
        />
      </Row>
      {replies.map(
        (r, i) =>
          r.data?.sievePending && (
            <ErrorText key={accounts[i]?.id}>{at.pending(r.data.engineReason ?? '')}</ErrorText>
          ),
      )}
      {stop.isError && <ErrorText>{at.errors.generic}</ErrorText>}
      <Panel open={open !== null} title={at.reply} onClose={() => setOpen(null)} groups>
        <AutoreplySection turnOn={open?.turnOn ?? false} first={on[0]?.account.id ?? ''} />
      </Panel>
    </>
  );
}
