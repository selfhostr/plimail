// One line about the shadow api for compare.log, next to each comparison (G3: IDLE running, memory
// stable). The compare container shares the api's process namespace, so /proc/1 is the api's node.
import { readFileSync } from 'node:fs';

const now = new Date().toISOString();
let rss = 'unknown';
try {
  rss = readFileSync('/proc/1/status', 'utf8').match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 'unknown';
} catch {}
let health = 'unreachable';
let notIdling = '?';
let problems = '';
try {
  const res = await fetch(process.env.HEALTH_URL, {
    headers: { authorization: `Bearer ${process.env.HEALTH_TOKEN}` },
    signal: AbortSignal.timeout(10_000),
  });
  const body = await res.json();
  health = body.status;
  const accounts = body.accounts ?? [];
  notIdling = String(accounts.filter((a) => a.mode === 'idle' && !a.idling).length);
  problems = accounts
    .filter((a) => a.problem)
    .map((a) => `${a.accountId}=${a.problem}`)
    .join(', ');
} catch {}
console.log(
  `${now} api: rss_kb=${rss} health=${health} idle_not_running=${notIdling}${problems ? ` problems: ${problems}` : ''}`,
);
