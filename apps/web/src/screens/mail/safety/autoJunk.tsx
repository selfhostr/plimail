// The sign of a message the junk filter moved to Junk (specs/api/junk-filter.md#junkfiltermessageverdict).
// Asked only for a message in the Junk folder: anywhere else the filter's move has been undone.
import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../../app/api.ts';
import { t } from '../../../strings.ts';
import { IconShieldAlert } from './icons.tsx';
import type { Sign } from './Safety.tsx';

export function useAutoJunkSign(messageId: string, inJunk: boolean): Sign | null {
  const q = useQuery({
    queryKey: ['junkFilter.messageVerdict', { id: messageId }],
    queryFn: ({ signal }) =>
      api.call(route('junkFilter.messageVerdict'), { params: { id: messageId } }, { signal }),
    enabled: inJunk,
    staleTime: 60_000,
  });
  const verdict = inJunk ? q.data?.autoJunk : null;
  if (!verdict) return null;
  return {
    key: 'autoJunk',
    tone: 'advisory',
    icon: <IconShieldAlert />,
    label: t.safety.autoJunk,
    text: t.safety.autoJunkText(Math.round(verdict.score * 100)),
  };
}
