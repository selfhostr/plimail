// « Transférer en pièce jointe »: the whole message goes as an .eml file, headers included, which is what an abuse
// desk or an IT team asks for. The server has no such part, so the source is read here (`mail.getRawMessage`),
// like any file added to a message, and a new message opens with it attached.
import { buildPath, route } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { defaultIdentity, identitiesOf } from '../../accounts/identities.ts';
import { replyIdentity } from '../../accounts/reply.ts';
import { api, useAccounts } from '../../app/api.ts';
import { notify } from '../mail/Notices.tsx';
import { usePreferences } from '../mail/queries.ts';
import { type Attachment, emptyDraft, prefixSubject } from './draft.ts';
import { base64Of, readDataUrl, roomLeft, safeFilename } from './files.ts';
import { useCompose } from './store.ts';
import { tc } from './strings.ts';

/** The file name the original goes by: its subject, `message` when it has none. */
export function emlName(subject: string | null): string {
  return safeFilename(`${(subject ?? '').trim() || 'message'}.eml`, 'message.eml');
}

export function useForwardAsAttachment() {
  const qc = useQueryClient();
  const accounts = useAccounts();
  const prefs = usePreferences();
  return useCallback(
    async (id: string) => {
      try {
        const message = await qc.fetchQuery({
          queryKey: ['mail.getMessage', { id }],
          queryFn: ({ signal }) => api.call(route('mail.getMessage'), { params: { id } }, { signal }),
          staleTime: 60_000,
        });
        const res = await fetch(buildPath(route('mail.getRawMessage').path, { id }), {
          credentials: 'same-origin',
        });
        if (!res.ok) throw new Error(String(res.status));
        const blob = new Blob([await res.arrayBuffer()], { type: 'message/rfc822' });
        const filename = emlName(message.subject);
        if (blob.size > roomLeft(0)) return notify(tc.tooLarge(filename, roomLeft(0)));
        const attachment: Attachment = {
          id: crypto.randomUUID(),
          filename,
          contentType: 'message/rfc822',
          size: blob.size,
          content: base64Of(await readDataUrl(blob, () => {})),
        };
        const list = accounts.data ?? [];
        const identities = identitiesOf(list);
        const fallback = defaultIdentity(identities, prefs.data?.defaultSender)?.value ?? 'account:';
        // The address the mail was sent to wins; a mail in an account that cannot send uses the default.
        const received = replyIdentity(message, list);
        const from = identities.some((i) => i.value === received) ? (received ?? fallback) : fallback;
        useCompose.getState().reopen({
          ...emptyDraft(from),
          subject: prefixSubject('Fwd', message.subject),
          attachments: [attachment],
        });
      } catch {
        notify(tc.forwardEmlFailed);
      }
    },
    [qc, accounts.data, prefs.data],
  );
}
