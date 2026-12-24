import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { WEB_VERSION } from '../../pages/version.ts';
import s from '../advanced/Advanced.module.css';
import { a } from '../advanced/strings.ts';
import { ErrorText, Row, Status, TextButton } from '../kit/Kit.tsx';
import { y } from './strings.ts';

/** The version of the app (and of the server when it is another), and whether a newer one is out. */
export function VersionRow() {
  const server = useQuery({
    queryKey: ['system.version'],
    queryFn: ({ signal }) => api.call(route('system.version'), {}, { signal }),
    retry: false,
  });
  const serverText = server.isPending ? y.loading : server.isError ? y.unavailable : server.data.version;
  const update = useQuery({
    queryKey: ['system.update'],
    queryFn: ({ signal }) => api.call(route('system.update'), {}, { signal }),
  });
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const u = update.data;
  const safeUrl = u?.url?.startsWith('https://') ? u.url : null;
  return (
    <>
      <Row
        label={
          <>
            {y.version} <span data-testid="web-version">{WEB_VERSION}</span>
          </>
        }
        setting={y.version}
        hint={
          serverText !== WEB_VERSION && (
            <>
              {y.server} : <span data-testid="server-version">{serverText}</span>
            </>
          )
        }
      >
        {u && (
          <Status tone={u.updateAvailable ? 'warn' : u.disabled || u.latest === null ? 'muted' : 'ok'} text>
            {u.disabled
              ? a.disabled
              : u.updateAvailable
                ? a.available(u.latest ?? '')
                : u.latest === null
                  ? a.unknownLatest
                  : a.upToDate}
          </Status>
        )}
        {safeUrl && u?.updateAvailable && (
          <a href={safeUrl} target="_blank" rel="noopener noreferrer" className={s.link}>
            {a.release}
          </a>
        )}
        {checkedAt && !update.isFetching && (
          <Status tone="muted" live>
            {a.checkedAt(checkedAt)}
          </Status>
        )}
        <TextButton
          // The answer is often the same "À jour" as before: the time says the check did happen.
          onPress={() => void update.refetch().then(() => setCheckedAt(new Date()))}
          isDisabled={update.isFetching}
        >
          {update.isFetching ? a.checking : a.check}
        </TextButton>
      </Row>
      {update.isError && <ErrorText>{a.updateError}</ErrorText>}
    </>
  );
}
