import { route } from '@plimail/client';
import { HttpResponse, http, type RequestHandler } from 'msw';
import { body, fail, mockRoute } from './route.ts';

type Job = {
  id: string;
  status: 'queued' | 'running' | 'ready' | 'failed';
  progress: number;
  size: number | null;
  error: string | null;
};

/** What the mock server holds and received, for tests to change and look at. */
export const dataMock = {
  /** Message-IDs already in the folder, per `accountId|folder`. */
  folder: new Map<string, Set<string>>(),
  imported: [] as string[],
  batches: [] as number[],
  /** Fail the next N batches with a 500. */
  failBatches: 0,
  /** Fail the message at these positions (counted over everything received). */
  rejectAt: new Set<number>(),
  received: 0,
  downloads: [] as string[],
  jobs: new Map<string, Job>(),
  /** The scopes of the last archive asked for. */
  exportScopes: [] as string[],
  jobPolls: 0,
  deletion: { scheduledFor: null as string | null },
  deletions: [] as { password: string; confirmation: string; code?: string }[],
  /** Two-factor is on (as `me` of the fixtures says), and the authenticator code the mock accepts. */
  totp: true,
  code: '123456',
  /** The user is the last administrator: scheduling answers 409. */
  lastAdmin: false,
  password: 'secret-passw0rd',
  /** How many cards of a .vcf the server refuses. */
  badCards: 0,
  davImports: [] as { kind: 'ics' | 'vcf'; id: string; text: string }[],
  unavailable: new Set<string>(),
};

function idOf(raw: string): string | null {
  const text = atob(raw);
  const m = /^message-id:\s*<([^>]*)>/im.exec(text);
  return m?.[1] ?? null;
}

const file = (name: string, type: string, text: string) =>
  new HttpResponse(text, {
    headers: { 'content-type': type, 'content-disposition': `attachment; filename="${name}"` },
  });

export const dataHandlers: RequestHandler[] = [
  mockRoute(route('mailTransfer.check'), async ({ request }) => {
    const b = await body<{ accountId: string; folder: string; messageIds: string[] }>(request);
    const have = dataMock.folder.get(`${b.accountId}|${b.folder}`) ?? new Set();
    return { known: b.messageIds.filter((x) => have.has(x)) };
  }),
  mockRoute(route('mailTransfer.import'), async ({ request }) => {
    const b = await body<{ accountId: string; folder: string; messages: { raw: string }[] }>(request);
    dataMock.batches.push(b.messages.length);
    if (dataMock.failBatches > 0) {
      dataMock.failBatches--;
      return fail(500, 'Internal error');
    }
    const key = `${b.accountId}|${b.folder}`;
    const have = dataMock.folder.get(key) ?? new Set<string>();
    dataMock.folder.set(key, have);
    return {
      results: b.messages.map((m, index) => {
        dataMock.received++;
        if (dataMock.rejectAt.has(dataMock.received))
          return { index, status: 'failed', error: 'Message mal formé' };
        const id = idOf(m.raw);
        if (id && have.has(id)) return { index, status: 'skipped' };
        if (id) have.add(id);
        dataMock.imported.push(id ?? '(sans id)');
        return { index, status: 'imported' };
      }),
    };
  }),
  http.get('*/api/mail-transfer/export', ({ request }) => {
    dataMock.downloads.push(new URL(request.url).search);
    if (dataMock.unavailable.has('mbox')) return fail(404, 'Not found');
    return file(
      'Perso-INBOX.mbox',
      'application/mbox',
      'From a@x.test Mon Dec  1 10:00:00 2026\nSubject: x\n\ny\n',
    );
  }),
  http.get('*/api/calendar/calendars/:id/export', ({ params }) => {
    dataMock.downloads.push(`ics:${params.id}`);
    return file('agenda.ics', 'text/calendar', 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
  }),
  http.get('*/api/address-books/:id/export', ({ params }) => {
    dataMock.downloads.push(`vcf:${params.id}`);
    return file('contacts.vcf', 'text/vcard', 'BEGIN:VCARD\r\nEND:VCARD\r\n');
  }),
  mockRoute(route('calendar.importIcs'), async ({ params, request }) => {
    const b = route('calendar.importIcs').body.safeParse(await body(request));
    if (!b.success) return fail(400, 'Invalid body');
    dataMock.davImports.push({ kind: 'ics', id: String(params.id), text: b.data.ics });
    return {
      dryRun: b.data.dryRun,
      total: 4,
      created: 2,
      skipped: 1,
      failed: [{ summary: 'Dentiste', reason: 'Unreadable start (DTSTART)' }],
      items: [],
    };
  }),
  mockRoute(route('addressBooks.importContacts'), async ({ params, request }) => {
    const b = await body<{ vcf: string }>(request);
    dataMock.davImports.push({ kind: 'vcf', id: String(params.id), text: b.vcf });
    return { imported: 3, skipped: 0, failed: dataMock.badCards };
  }),
  mockRoute(route('exports.start'), async ({ request }) => {
    dataMock.exportScopes = (await body<{ scopes: string[] }>(request)).scopes;
    const job: Job = { id: 'job-1', status: 'queued', progress: 0, size: null, error: null };
    dataMock.jobs.set(job.id, job);
    return job;
  }),
  mockRoute(route('exports.get'), ({ params }) => {
    const job = dataMock.jobs.get(String(params.id));
    if (!job) return fail(404, 'Not found');
    dataMock.jobPolls++;
    if (job.status !== 'ready' && job.status !== 'failed') {
      job.progress = Math.min(100, job.progress + 50);
      job.status = job.progress >= 100 ? 'ready' : 'running';
      if (job.status === 'ready') job.size = 5 * 1024 * 1024;
    }
    return job;
  }),
  http.get('*/api/exports/:id/download', () => file('plimail-export.tar.gz', 'application/gzip', 'GZ')),
  mockRoute(route('auth.deletionStatus'), () => dataMock.deletion),
  mockRoute(route('auth.scheduleDeletion'), async ({ request }) => {
    const b = await body<{ password: string; confirmation: string; code?: string }>(request);
    dataMock.deletions.push(b);
    if (b.password !== dataMock.password)
      return fail(403, 'The current password is wrong', { code: 'wrong_password' });
    if (dataMock.totp && b.code === undefined) return fail(400, 'Code required', { code: 'code_required' });
    if (dataMock.totp && b.code !== dataMock.code) return fail(403, 'Invalid code', { code: 'wrong_code' });
    if (dataMock.lastAdmin) return fail(409, 'Last administrator', { code: 'last_admin' });
    dataMock.deletion = { scheduledFor: '2027-01-01T00:00:00.000Z' };
    return dataMock.deletion;
  }),
  mockRoute(route('auth.cancelDeletion'), () => {
    dataMock.deletion = { scheduledFor: null };
    return { ok: true };
  }),
];

export function resetDataMocks() {
  dataMock.folder.clear();
  dataMock.imported.length = 0;
  dataMock.batches.length = 0;
  dataMock.failBatches = 0;
  dataMock.rejectAt.clear();
  dataMock.received = 0;
  dataMock.downloads.length = 0;
  dataMock.jobs.clear();
  dataMock.exportScopes = [];
  dataMock.jobPolls = 0;
  dataMock.deletion = { scheduledFor: null };
  dataMock.deletions.length = 0;
  dataMock.totp = true;
  dataMock.lastAdmin = false;
  dataMock.davImports.length = 0;
  dataMock.badCards = 0;
  dataMock.unavailable.clear();
}
