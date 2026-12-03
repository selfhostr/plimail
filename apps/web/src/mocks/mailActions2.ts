// MSW handlers of the second round of mail actions: categories, junk, block list, pin, mute and the
// attachments view, on the in-memory mailbox of `mailFixtures.ts`. Pin, mute and the attachments list are
// asked on #49 and defined in `screens/mail/actions/routes.ts`.
import { route as contractRoute, type RouteId } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import { attachmentsRoute, muteRoute, pinRoute } from '../screens/mail/actions/routes.ts';
import * as mail from './mailFixtures.ts';

function path(id: RouteId): string {
  return `*${contractRoute(id).path}`;
}

const notFound = () => HttpResponse.json({ error: 'Message not found' }, { status: 404 });

/** Addresses on the block list, for the tests. */
export const blocked: string[] = [];

export const mailActionHandlers = [
  http.patch(path('mail.setCategory'), async ({ params, request }) => {
    const m = mail.findMail(String(params.id));
    if (!m) return notFound();
    const { category } = (await request.json()) as { category: string };
    mail.flagsState.category.set(m.id, category);
    return HttpResponse.json({ ok: true, category });
  }),
  http.post(path('mail.markSpam'), ({ params }) => {
    const m = mail.findMail(String(params.id));
    if (!m) return notFound();
    mail.moveMail(m.id, 'Junk');
    return HttpResponse.json({ ok: true, folder: 'Junk', newUid: 1 });
  }),
  http.post(path('mail.markHam'), ({ params }) => {
    const m = mail.findMail(String(params.id));
    if (!m) return notFound();
    mail.moveMail(m.id, 'INBOX');
    return HttpResponse.json({ ok: true, folder: 'INBOX', newUid: 1 });
  }),
  http.post(path('blockList.add'), async ({ request }) => {
    const { emailAddress } = (await request.json()) as { emailAddress: string };
    blocked.push(emailAddress);
    return HttpResponse.json(
      {
        id: `b${blocked.length}`,
        user_id: 'u',
        email_address: emailAddress,
        created_at: new Date().toISOString(),
      },
      { status: 201 },
    );
  }),
  http.patch(`*${pinRoute.path}`, async ({ params, request }) => {
    const m = mail.findMail(String(params.id));
    if (!m) return notFound();
    const { pinned } = (await request.json()) as { pinned: boolean };
    if (pinned) mail.flagsState.pinned.add(m.id);
    else mail.flagsState.pinned.delete(m.id);
    return HttpResponse.json({ ok: true, pinned });
  }),
  http.patch(`*${muteRoute.path}`, async ({ params, request }) => {
    const { muted } = (await request.json()) as { muted: boolean };
    const threadId = decodeURIComponent(String(params.threadId));
    if (muted) mail.flagsState.muted.add(threadId);
    else mail.flagsState.muted.delete(threadId);
    return HttpResponse.json({ ok: true, muted });
  }),
  http.get(`*${attachmentsRoute.path}`, ({ request }) => {
    const q = new URL(request.url).searchParams;
    return HttpResponse.json(
      mail.listAttachments(new Date(), {
        accountId: q.get('accountId'),
        kind: q.get('kind'),
        offset: Number(q.get('offset') ?? 0),
        limit: Number(q.get('limit') ?? 50),
      }),
    );
  }),
];
