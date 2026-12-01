# Load test

Starts the real `src/main.ts` (fake mail engine) on a throwaway lab database and measures it from outside.

```bash
pnpm lab:up
pnpm --filter @plimail/api load                        # all four scenarios, tables on stderr (about 6 minutes)
pnpm --filter @plimail/api load --scenario ws          # ws | reads | login | pool, comma separated
pnpm --filter @plimail/api load --json > result.json   # also print the numbers as JSON on stdout
# knobs: --users 200  --seconds 15  --rate 10 (WebSocket events per user per second)  --logins 50
```

It creates a database with `createTestDb()` (`PLIMAIL_TEST_DATABASE_URL`, default the lab Postgres on 5433),
loads `../perf/seed.sql` (50 000 messages for the `perf` user), 200 users with a bcrypt cost 12 password and a
session each (inserted directly: cookies are signed like the server does), and 12 "reader" users with a copy of
2 500 messages (search is limited to 60 a minute per user, so the search traffic is spread over them). The
database is dropped at the end, also on failure. Seeding takes 1 to 1.5 minutes.

`probe.ts` is preloaded into the API process (`node --import`), so `main.ts` runs unchanged. It captures the
event bus, the WebSocket hub and the Postgres pool and answers over IPC: memory (after a forced GC), event-loop
delay (`monitorEventLoopDelay`), listener and socket counts, pool counts, and it publishes the bus events.

| Scenario | What it does                                                                                                                                                                                                      | What it reports                                                                                                                                    |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ws`     | 200 users each open a WebSocket; the bus publishes 10 events per user per second (2 000 events/s), then a burst of 50 events per user (10 000 at once); half of the sockets close, half are dropped; three cycles | connect time, lost frames, delivery latency p50/p95/p99, process memory after GC at each step, hub clients, sockets, bus listeners, active handles |
| `reads`  | open loop (requests start on schedule, latency counted from the scheduled instant) at 50 then 100 req/s over lists, threaded lists, a deep page, threads, search, counters and folders                            | p50/p95/p99/max and errors per route, event-loop delay, pool peak and queue                                                                        |
| `login`  | 50 logins fired at once (distinct users) in the middle of 50 req/s of reads                                                                                                                                       | read latency without and during the burst, login latency, event-loop delay                                                                         |
| `pool`   | closed loop with 5 to 200 concurrent clients on two heavy lists, then the 10 pool connections held for 5 s                                                                                                        | throughput, latency, Postgres connections, pool queue, how long `/api/health` waits                                                                |

A 429 (the per-user search limit, the sign-in budget is raised to 100 for the burst) is counted apart from errors.
Numbers depend on the machine (the API, Postgres and the generator share it): compare two runs made back to
back. The generator is plain `node:http` and `ws`, no new dependency.
