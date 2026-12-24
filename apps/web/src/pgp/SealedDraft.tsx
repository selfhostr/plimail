import { useEffect, useEffectEvent } from 'react';
import type { Opened } from './mime.ts';
import { PgpBody } from './PgpReader.tsx';
import { usePgpReading } from './reader.ts';

/** An encrypted draft on its way to the composer: opened at once with a key this tab holds, else asked for. */
export function SealedDraft({
  id,
  from,
  onOpen,
}: {
  id: string;
  from: string | null;
  onOpen: (opened: Opened) => void;
}) {
  const reading = usePgpReading(id, 'encrypted', from);
  const plain = reading.kind === 'encrypted' ? reading.plain : null;
  const open = useEffectEvent(onOpen);
  useEffect(() => {
    if (plain) open(plain.opened);
  }, [plain]);
  return reading.kind === 'encrypted' && !plain ? <PgpBody reading={reading} /> : null;
}
