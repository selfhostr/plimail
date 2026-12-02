// Work started after a response is sent (the reset-link lookup and mail, auth event rows) is tracked here so a
// test can wait for it before it truncates tables: on a real Postgres the TRUNCATE (AccessExclusiveLock) would
// otherwise wait on a straggler holding a row lock and deadlock with it. Behaviour in production is unchanged:
// the caller still does not wait.
const inFlight = new Set<Promise<unknown>>();

/** Records a task that outlives its request; returns it untouched. */
export function background<T>(task: Promise<T>): Promise<T> {
  inFlight.add(task);
  const forget = () => {
    inFlight.delete(task);
  };
  task.then(forget, forget);
  return task;
}

/** Resolves once every task started so far, and any it starts in turn, is settled. For tests. */
export async function backgroundIdle(): Promise<void> {
  while (inFlight.size) await Promise.allSettled([...inFlight]);
}
