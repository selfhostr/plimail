// Time bounds in the mime tests are on CPU time, not wall time. A busy machine (parallel turbo tasks,
// several agents, a shared CI runner) stretches the wall clock by however many processes share the
// cores, but not the work this process does, and the work is what tells linear from quadratic.

const ms = (since: NodeJS.CpuUsage) => {
  const d = process.cpuUsage(since);
  return (d.user + d.system) / 1000;
};

/** CPU milliseconds `f` took, the lowest of `runs` calls (the first one pays for compiling). */
export function cpuMs(f: () => unknown, runs = 1): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < runs; i += 1) {
    const start = process.cpuUsage();
    f();
    best = Math.min(best, ms(start));
  }
  return best;
}

/** The value of `f` and the CPU milliseconds it took, awaits included (nothing else runs meanwhile). */
export async function cpuTimed<T>(f: () => Promise<T> | T): Promise<{ value: T; ms: number }> {
  const start = process.cpuUsage();
  const value = await f();
  return { value, ms: ms(start) };
}
