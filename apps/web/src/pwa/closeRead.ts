// A message read somewhere else (another device, another tab) leaves no notification behind on this one.
type Registration = {
  getNotifications(filter?: { tag?: string }): Promise<{ close(): void }[]>;
};

/** The ids of the messages an event marks as read. */
export function readIds(event: { type: string; changes?: { id: string; is_read?: boolean }[] }): string[] {
  if (event.type !== 'message_flags') return [];
  return (event.changes ?? []).filter((c) => c.is_read === true).map((c) => c.id);
}

export async function closeNotifications(ids: readonly string[], reg: Registration): Promise<number> {
  let closed = 0;
  for (const id of ids) {
    for (const n of await reg.getNotifications({ tag: `msg:${id}` })) {
      n.close();
      closed++;
    }
  }
  return closed;
}

export function closeForEvent(event: Parameters<typeof readIds>[0]): void {
  const ids = readIds(event);
  if (ids.length === 0 || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker
    .getRegistration('/')
    .then((reg) => (reg ? closeNotifications(ids, reg) : 0))
    .catch(() => undefined);
}
