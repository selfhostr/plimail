// `/mail?messageId=`: the link of a task's mail chip while the mail is not looked up yet (a task only carries
// a Message-ID). The mail is found by `mail.messageByMessageId` and opened in its folder; when it is not
// synced, every inbox stays on screen without the parameter.
import { useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useOriginMail } from './originMail.ts';

export function useOpenByMessageId(messageId: string | undefined) {
  const navigate = useNavigate();
  const found = useOriginMail(messageId ?? null);
  const hit = messageId ? found.data : undefined;
  const missing = !!messageId && found.isError;
  useEffect(() => {
    if (hit) {
      void navigate({
        to: '/mail/$account/$folder',
        params: { account: hit.accountId, folder: hit.folder },
        search: { m: hit.id },
        replace: true,
      } as never);
    } else if (missing) {
      void navigate({ to: '/mail', search: {}, replace: true } as never);
    }
  }, [hit, missing, navigate]);
}
