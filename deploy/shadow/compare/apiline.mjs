// One line about the shadow api for compare.log, next to each comparison (G3: IDLE running, memory
// stable). The compare container shares the api's process namespace: serverRss.mjs finds the api's node.
import { serverRssKb } from './serverRss.mjs';

const now = new Date().toISOString();
const rss = serverRssKb();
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
