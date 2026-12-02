# Scale soak

The soak (`src/run.ts`) with 50 accounts and 200 000 messages instead of 10 accounts and 700: does the real
engine stay inside its budgets, and how long does a first sync take, when the mailboxes are big?

## Profile

`--profile=scale` (`PROFILES.scale` in `src/scale.ts`), against its own stack (`compose.scale.yml`, project
`plimail-soak-scale`, ports 2153 / 9484 / 12601-12650 / 6444, so it runs beside the default soak):

- 50 accounts on one host, `IMAP_MAX_PERSISTENT_PER_HOST=40`: soak41..soak50 are poll-only;
- soak01..soak03 hold a 50 000-message INBOX, soak04..soak07 and soak50 (poll-only) a 10 000-message
  folder `Big`, every account the soak's small folders (INBOX 40, Archive 15, Work 10, Trash 5);
- the big folders are written straight into the maildirs by `seed-big.sh` (4 s; 200 000 APPENDs take over
  an hour because each one rewrites the maildir's uidlist);
- Postgres preloads `pg_stat_statements`; the soak's own queries run as the role `soak_probe`, so the
  statistics and the connection counts are the engine's;
- besides the soak's chaos (another client on every mailbox, Toxiproxy cuts, latency and hangs), one user
  action a second through the engine as the API calls it: `fetchBody` (60 %), star or unstar (25 %), move
  between Archive and Work (15 %), timed per phase. It pauses while the soak waits for convergence.

Measured every 10 s: heap and RSS, the engine's IMAP sockets against the host budget (40 persistent × 5, 2
background slots, 1 staleness probe = 203), the engine's pg pool (open, waiting) and Postgres backends, event-loop delay. Then the
first-sync time of each account, action latency, and the statements by total and by worst time.

```bash
PLIMAIL_SCHEMA_SQL=$PWD/packages/core/test/schema.sql pnpm lab:soak:scale:up   # stack + seed-big.sh
pnpm lab:soak --profile=scale --minutes=45 --seed=4242
pnpm lab:soak:scale:down
```

The JSON next to the log (`--out`, default `$TMPDIR/plimail-soak`) has the whole timeline.

## Results

vps01 (8 cores, Docker), seed 4242, generic provider profile (100 headers per batch, 1.5 s apart).
Before: `noe/batch-2` at a3d1923. After: this branch.

|                                                            | before                                       | after                                                          |
| ---------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------- |
| first sync, small accounts                                 | 74–93 s                                      | 54–106 s                                                       |
| first sync, 10 000-message folder (persistent / poll-only) | 256–275 s / 541 s                            | 264 s / 465 s                                                  |
| first sync, 50 000-message INBOX                           | 1 306 s (soak01); soak02 and soak03 never    | 1 235–1 252 s, all three                                       |
| whole fleet in step                                        | never (lost flags, see 3)                    | 1 261 s                                                        |
| persistent sessions / IMAP sockets, peak                   | 41 / 205 (budget 40 / 203)                   | 40 / 203 (budget 40 / 203)                                     |
| tick timeouts, `account_error`                             | 21 + 6 initial, 3 "connection keeps failing" | none                                                           |
| big accounts offline                                       | 7 → 37 min (reconnect ladder)                | never                                                          |
| heap after GC during the fills                             | 80 → 150 MB, growing                         | 45 MB, flat                                                    |
| heap peak (no GC) / RSS at the end                         | 283 MB / 796 MB                              | 230 MB / 427 MB                                                |
| pg pool (10): peak waiting / samples with waiters          | 49 / 4 of 366 (start-up)                     | 62 / 3 of 130 (start-up)                                       |
| event-loop delay during the fills, p99 / max               | 162 / 227 ms                                 | 147 / 222 ms                                                   |
| Postgres, engine statements                                | 452 k, 244 s in 66 min                       | 435 k, 207 s in 43 min                                         |
| `fetchBody` during the fills, p50 / p95 / p99              | 61 / 599 / 928 ms                            | 59 / 601 / 801 ms                                              |
| star / unstar during the fills, p50 / p95                  | 190 / 506 ms                                 | 121 / 439 ms                                                   |
| move during the fills, p50 / p95                           | 207 / 407 ms                                 | 114 / 310 ms                                                   |
| chaos rounds converged                                     | none run (the initial sync never converged)  | 4 of 4, in 96–170 s (19 faults: 11 cuts, 3 hangs, 5 latencies) |

The before run lasted 66 minutes instead of 45: the initial sync never converged, so the soak waited out
its 60-minute bound, and its single chaos round was skipped (a soak bug, fixed). After: PASS, no violation.

During the chaos rounds (after only), with the engine in step and faults on a few accounts: `fetchBody`
p50 / p95 / p99 12 / 73 / 137 ms, star or unstar 9 / 173 ms (one push at 7.9 s on a slowed account), move
14 / 64 ms; one failure of each, all on faulted accounts.

The host budget counts the staleness probe's fresh login (one at a time): 40 × 5 + 2 + 1 = 203. Before the
fix the soak's budget left it out and the 41st persistent account took 205.

The event-loop delay includes the soak's own convergence probe, which reads every row of the 50 accounts
every 5 s in the same process; the engine alone was not profiled.

## What was wrong, and the fix

1. **Persistent budget exceeded under concurrent starts** (`conn/manager.ts`). `start()` awaited its own
   connect, which lasts the first sync, inside the loop applying the per-host plan to the other accounts;
   the rest of that stale plan then promoted accounts newer starts had demoted. 41 persistent sessions for
   40. The plan is applied to the others before the await. Test: `conn/manager.budget.test.ts` (50
   concurrent starts, three with a first sync of minutes: exactly the 40 oldest persistent; 48 before).

2. **A big first fill cost the account its connection** (`engine/engine.ts`, `engine/tickBudget.ts`). The
   INBOX fill ran inside the tick: the tick timed out at 60 s, every later tick queued another INBOX sync
   behind the fill and timed out at 55 s, each timeout dropped the persistent session, and after five the
   account showed "IMAP connection keeps failing" and waited out the reconnect ladder, 30 minutes offline
   for each 50 000-message account. Poll-only ticks were cut mid-batch by their own clock. The folder work
   of a tick now has a 40 s budget: on the persistent connection a longer INBOX sync goes on on pool clients
   and later ticks leave INBOX to it while it writes batches (one that writes nothing for 3 min is aborted
   and fails the tick, loudly); the drain goes on past the tick the same way; a poll-only tick hands its
   syncs a signal that stops them at a batch boundary inside the budget. Tests in `engine/engine.test.ts`
   ("tick budget"): the tick returns at the budget, later ticks start no second INBOX sync, the walk
   starts when the fill ends, a stalled run is aborted, a poll-only sync is told to stop in time.

3. **A resumed first fill lost flag changes for good** (`sync/plan.ts`). Resumed after an interruption, a
   first fill on a CONDSTORE server read the flags of the newest 50 cached rows only (2 000 on a membership
   check), then recorded HIGHESTMODSEQ as the CHANGEDSINCE baseline: a flag changed since the interrupted
   run on an older row was below the baseline and never read again. Two INBOXes kept a `\Flagged` missing
   until the end of the run, and the soak never saw the fleet in step. The resumed fill now reads the flags
   of every cached row once. Test: `sync/plan.test.ts` ("a resumed fill bigger than the full flag scan").

4. **A first fill held every parsed row in memory** (`sync/exec/inserted.ts`). The rows were kept until the
   fill ended, for an announcement that needs the newest 20: about 1 KB a row, 110 MB of heap for the three
   fills, and an RSS that stayed at 774 MB afterwards. A first fill now keeps its newest 20 and a count.
   Test: `sync/exec/inserted.test.ts`.

The soak itself: the minute check looked at the 50 accounts one after the other, up to 20 s each (now in
parallel); the first chaos round was skipped when the initial sync used up the run; the core migrations
(`pending_flag_pushes`) were not applied to the soak database.

## Not changed, worth knowing

- The first fill is paced by the provider profile (generic: 100 headers every 1.5 s, about 2 400 messages
  a minute per folder): a 50 000-message INBOX takes about 20 minutes whatever the machine. Postgres and
  the event loop are far from the limit while it runs.
- The other folders of a new account wait for its INBOX fill (the walk starts after it), so Archive, Work
  and Trash of the big accounts arrive after 20 minutes too. `MailEngine.syncFolder('INBOX')` from the API
  queues behind a running fill.
- Each header batch recounts the folder (`refreshCachedCounts`, 14 ms mean on 50 000 rows, quadratic over a
  fill) and the snippet indexer writes one row per statement (100 k updates): together a quarter of the
  engine's Postgres time, not a bottleneck at this size.
- The pg pool (10) queues briefly when 50 accounts start at once.
