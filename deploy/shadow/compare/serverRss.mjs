// The api's memory for the G3 overnight criterion (rss_kb flat). The compare container shares the api's
// process namespace, but PID 1 there is tini (the image's ENTRYPOINT), whose RSS never moves: measure
// the `node dist/server.mjs` process instead.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Whether a NUL-separated /proc/<pid>/cmdline is the api server: node, then (after flags) dist/server.mjs. */
export function isServerCmdline(cmdline) {
  const args = cmdline.split('\0').filter(Boolean);
  if (args.length < 2 || !/(^|\/)node$/.test(args[0])) return false;
  const script = args.slice(1).find((a) => !a.startsWith('-'));
  return script === 'dist/server.mjs' || script?.endsWith('/dist/server.mjs') === true;
}

/**
 * VmRSS in kB of the oldest `node dist/server.mjs` under `proc`, or 'unknown' when there is none (an api
 * that stopped must not look flat). A `--check-config` run is not the server and is skipped.
 */
export function serverRssKb(proc = '/proc') {
  let pids;
  try {
    pids = readdirSync(proc)
      .filter((d) => /^\d+$/.test(d))
      .map(Number)
      .sort((a, b) => a - b);
  } catch {
    return 'unknown';
  }
  for (const pid of pids) {
    try {
      const cmdline = readFileSync(join(proc, String(pid), 'cmdline'), 'utf8');
      if (!isServerCmdline(cmdline) || cmdline.includes('--check-config')) continue;
      const rss = readFileSync(join(proc, String(pid), 'status'), 'utf8').match(/^VmRSS:\s+(\d+)/m)?.[1];
      if (rss) return rss;
    } catch {
      // The process ended between the listing and the read.
    }
  }
  return 'unknown';
}
