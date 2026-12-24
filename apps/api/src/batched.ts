/**
 * Turns a read of many into a read of one, without the many queries: what is asked for in one turn of the event loop
 * goes out as a single `read`. Nothing is kept: a value is always read after it was asked for.
 */
export function batched<V>(
  read: (keys: string[]) => Promise<ReadonlyMap<string, V>>,
): (key: string) => Promise<V | undefined> {
  let open: { keys: Set<string>; values: Promise<ReadonlyMap<string, V>> } | null = null;
  return async (key) => {
    if (!open) {
      const keys = new Set<string>();
      const values = new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
        open = null;
        return read([...keys]);
      });
      open = { keys, values };
    }
    open.keys.add(key);
    return (await open.values).get(key);
  };
}
