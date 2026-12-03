import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, useCalendars } from '../../app/api.ts';
import { useTaskLists } from '../../screens/tasks/api.ts';
import { useAddressBooks } from '../kit/addressBooks.ts';
import { ErrorText, Group, Row, Status, TextButton } from '../kit/Kit.tsx';
import { DownloadError, downloadFile, saveBlob } from './download.ts';
import { Controls, pick, Select, useAccountFolders } from './parts.tsx';
import { downloadPaths } from './routes.ts';
import { d } from './strings.ts';

type State = { kind: 'idle' } | { kind: 'busy' } | { kind: 'done' } | { kind: 'error'; message: string };

/** Runs one export and keeps its state for the row that started it. */
function useExport(what: string) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  async function run(job: () => Promise<void>) {
    setState({ kind: 'busy' });
    try {
      await job();
      setState({ kind: 'done' });
    } catch (err) {
      const unavailable = err instanceof DownloadError && err.status === 404;
      setState({ kind: 'error', message: unavailable ? d.unavailable : d.downloadFailed(what) });
    }
  }
  return { state, run };
}

function ExportRow({
  label,
  hint,
  what,
  controls,
  disabled,
  job,
}: {
  label: string;
  hint: string;
  what: string;
  controls?: React.ReactNode;
  disabled?: boolean;
  job: () => Promise<void>;
}) {
  const { state, run } = useExport(what);
  return (
    <>
      <Row label={label} hint={hint}>
        <Controls>
          {controls}
          {state.kind === 'done' && (
            <Status tone="ok" live>
              {d.downloaded}
            </Status>
          )}
          <TextButton
            aria-label={`${d.download} : ${label}`}
            isDisabled={disabled || state.kind === 'busy'}
            onPress={() => void run(job)}
          >
            {state.kind === 'busy' ? d.downloading : d.download}
          </TextButton>
        </Controls>
      </Row>
      {state.kind === 'error' && <ErrorText>{state.message}</ErrorText>}
    </>
  );
}

function MailExport() {
  const [acc, setAcc] = useState('');
  const [folder, setFolder] = useState('');
  const f = useAccountFolders(acc);
  const path = pick(folder, f.folders);
  return (
    <ExportRow
      label={d.mailExport}
      hint={d.mailExportHint}
      what={d.mailExport}
      disabled={f.account === '' || path === ''}
      controls={
        <>
          <Select label={d.account} value={f.account} onChange={setAcc} options={f.accounts} />
          <Select label={d.folder} value={path} onChange={setFolder} options={f.folders} />
        </>
      }
      job={() => downloadFile(downloadPaths.mbox, { accountId: f.account, folder: path }, 'mails.mbox')}
    />
  );
}

function CalendarExport() {
  const [cal, setCal] = useState('');
  const calendars = useCalendars();
  const options = (calendars.data ?? []).map((c) => ({ value: c.id, label: c.name }));
  const id = pick(cal, options);
  return (
    <ExportRow
      label={d.calendarExport}
      hint={d.calendarExportHint}
      what={d.calendarExport}
      disabled={id === ''}
      controls={<Select label={d.calendar} value={id} onChange={setCal} options={options} />}
      job={() => downloadFile(downloadPaths.ics(id), undefined, 'agenda.ics')}
    />
  );
}

function ContactsExport() {
  const [book, setBook] = useState('');
  const books = useAddressBooks();
  const options = (books.data ?? []).map((b) => ({ value: b.id, label: b.name }));
  const id = pick(book, options);
  return (
    <ExportRow
      label={d.contactsExport}
      hint={d.contactsExportHint}
      what={d.contactsExport}
      disabled={id === ''}
      controls={<Select label={d.book} value={id} onChange={setBook} options={options} />}
      job={() => downloadFile(downloadPaths.vcf(id), undefined, 'contacts.vcf')}
    />
  );
}

function TasksExport() {
  const [list, setList] = useState('');
  const lists = useTaskLists();
  const options = (lists.data?.lists ?? []).map((l) => ({ value: l.id, label: l.name }));
  const id = pick(list, options);
  return (
    <ExportRow
      label={d.tasksExport}
      hint={d.tasksExportHint}
      what={d.tasksExport}
      disabled={id === ''}
      controls={<Select label={d.list} value={id} onChange={setList} options={options} />}
      job={() => downloadFile(downloadPaths.tasks(id), undefined, 'taches.ics')}
    />
  );
}

function SettingsExport() {
  // Built here from the routes that exist: nothing secret is in these answers (no password, no token).
  const prefs = useQuery({
    queryKey: ['auth.getPreferences'],
    queryFn: ({ signal }) => api.call(route('auth.getPreferences'), {}, { signal }),
  });
  return (
    <ExportRow
      label={d.settingsExport}
      hint={d.settingsExportHint}
      what={d.settingsExport}
      disabled={prefs.isPending}
      job={async () => {
        const [preferences, signatures, rules] = await Promise.all([
          api.call(route('auth.getPreferences'), {}),
          api.call(route('signatures.list'), {}),
          api.call(route('rules.list'), {}),
        ]);
        const json = JSON.stringify(
          { version: 1, exportedAt: new Date().toISOString(), preferences, signatures, rules },
          null,
          2,
        );
        saveBlob(new Blob([json], { type: 'application/json' }), 'plimail-reglages.json');
      }}
    />
  );
}

export function ExportGroup() {
  return (
    <Group title={d.exportTitle} hint={d.exportHint} wide>
      <MailExport />
      <CalendarExport />
      <ContactsExport />
      <TasksExport />
      <SettingsExport />
    </Group>
  );
}
