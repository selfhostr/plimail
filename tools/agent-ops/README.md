# agent-ops

How we run plimail with Claude Code agents: one orchestrator session per developer, a pool of
worker agents, and two small scripts that keep the pool moving. Nothing here is specific to one
person: pass your own GitHub login to the scripts.

## Operating model

1. **Backlog file.** Keep a file of ready tasks (one line each: issue number, scope, files it
   may touch, what "done" means). A task is "ready" only when an agent can start it without
   asking anyone. Anything that needs a human decision is not in the backlog yet.
2. **Fixed pool of N agents.** Pick N from the machine, not from ambition (6 vCPU: 4 to 6).
   When an agent finishes, the orchestrator immediately starts the next backlog task. No
   deliberation, no batching: refill is mechanical.
3. **Each agent owns its PR until merged.** Worktree `.worktrees/<topic>`, branch
   `<prefix>/<topic>`, then CI, merge of `origin/main` on conflicts (no force-push), replies to
   review comments, and `gh pr merge --squash --delete-branch` (or `--auto --squash`) once green
   with no CHANGES_REQUESTED. The agent reports only when the PR is merged, or when it is blocked
   by something only a human can decide (interface change, secrets, prod data), saying exactly
   what is needed.
4. **Watchdog every 15 minutes.** A cron job, or `CronCreate` inside the Claude session, runs
   `progress.sh`. On each tick the orchestrator:
   - merges green PRs with `fastmerge.sh` (the `ACTION:` line lists them);
   - sends conflicting or red-CI PRs to their owning agent;
   - refills the pool from the backlog;
   - treats a `STALLED:` line first: find out why nothing merged or was pushed (dead agent,
     rate limit, CI down) before doing anything else.
5. **Local test budget.** Agents share one VM. Locally run only the formatter, typecheck and
   the test files they touched. CI runs the full suites. Never run the whole monorepo test
   run on the VM while the pool is busy.
6. **Human decisions batched once a day** on issue #49, the coordination channel between the
   two orchestrators. Prefix each comment with the author tag: `[rox]` for Theroxat's session,
   `[noe]` for laupernoe's session. Questions are numbered, closed (yes/no or A/B), with a default
   that applies if nobody answers.
7. **Token-limit resume.** Before stopping or when a rate limit hits, the orchestrator writes a
   `RESUME POINT` in its memory: in-flight agents and PRs, the backlog position, pending
   decisions. It then schedules a wakeup for after the reset; on wakeup it reads the
   RESUME POINT, re-checks `progress.sh`, and refills the pool.
8. **Check GitHub status before blaming CI.** If many unrelated PRs go red or checks never
   start, look at https://www.githubstatus.com first. During an outage keep polling every 10
   minutes (up to 3 hours) instead of re-running jobs or editing code.

## Scripts

Both need `gh` (authenticated) and `jq`. Run them from any checkout of the repository.

```bash
# numbers about your open and merged PRs; prints ACTION and STALLED lines
tools/agent-ops/progress.sh                      # author defaults to @me
tools/agent-ops/progress.sh --author laupernoe --repo selfhostr/plimail

# squash-merge the listed PRs if green, non-draft, conflict-free, no CHANGES_REQUESTED
tools/agent-ops/fastmerge.sh 264 235 226
```

- `progress.sh` reads merged PRs through GraphQL ordered by update time. Do not replace it with
  `gh pr list --state merged` (sorted by creation date: a PR opened long ago and merged just now
  is missed, so counts read 0) or with search (its index lags by minutes).
- `fastmerge.sh` does not re-run CI on the latest main; main CI catches semantic clashes after the
  merge. If the repository enables auto-merge, it runs `gh pr merge --auto --squash` instead.

## Example watchdog

```cron
*/15 * * * * cd /path/to/plimail && tools/agent-ops/progress.sh >> /tmp/progress.log 2>&1
```

Inside Claude Code, schedule the same command with `CronCreate` (`*/15 * * * *`) so the
orchestrator reads the output and acts on it.
