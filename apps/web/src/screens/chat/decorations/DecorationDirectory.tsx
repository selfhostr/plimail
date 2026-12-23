// Mounted once by the rail for a user in an organisation whose server has decorations (a lazy chunk: nothing of it is in
// the first load). Loads `chat.decorationDirectory` once and puts it in the store every avatar reads; the `profile`
// event of the socket invalidates the query, so a change shows at once, with no request per avatar or per mail.
import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from '../../../app/api.ts';
import { setDirectory } from './store.ts';

export default function DecorationDirectory() {
  const directory = useQuery({
    queryKey: ['chat.decorationDirectory'],
    queryFn: ({ signal }) => api.call(route('chat.decorationDirectory'), {}, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const data = directory.data;
  useEffect(() => {
    if (data) setDirectory(data.version, data.entries);
  }, [data]);
  // The decorations leave with the component (a sign-out, a user who left the organisation).
  useEffect(() => () => setDirectory(null, []), []);
  return null;
}
