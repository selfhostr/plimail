// Shadow run comparison: the old backend's database against the new backend's, read-only.
//   OLD_DATABASE_URL=... NEW_DATABASE_URL=... [SKIP_ACCOUNTS=id,id] node scripts/shadow-compare.ts [--sample=5] [--ignore-counts]
// Accounts match by id, folders by (account id, path). Per folder it compares the UID set of live messages
// (is_deleted IS NOT TRUE: the old backend may leave NULL where the new schema says false), \Seen and \Flagged per common UID, and the folders.total_count / unread_count columns.
// Exit 0 when identical, 1 on any difference, 2 when it could not run.
import pg from 'pg';

export type Msg = { uid: number; seen: boolean; flagged: boolean };
export type FolderRow = { total: number | null; unread: number | null };
export type FolderSide = { msgs: Msg[]; counts?: FolderRow };
export type FolderDiff = {
  missingInNew: number[];
  extraInNew: number[];
  seenDiff: number[];
  flaggedDiff: number[];
  countsDiff?: { old: FolderRow; new: FolderRow };
};

const sorted = (xs: Iterable<number>) => [...xs].sort((a, b) => a - b);

/** Null when the two sides of a folder agree. A folder row present on one side only counts as a counts diff. */
export function compareFolder(
  oldSide: FolderSide,
  newSide: FolderSide,
  ignoreCounts = false,
): FolderDiff | null {
  const o = new Map(oldSide.msgs.map((m) => [m.uid, m]));
  const n = new Map(newSide.msgs.map((m) => [m.uid, m]));
  const diff: FolderDiff = { missingInNew: [], extraInNew: [], seenDiff: [], flaggedDiff: [] };
  for (const [uid, m] of o) {
    const other = n.get(uid);
    if (!other) diff.missingInNew.push(uid);
    else {
      if (m.seen !== other.seen) diff.seenDiff.push(uid);
      if (m.flagged !== other.flagged) diff.flaggedDiff.push(uid);
    }
  }
  for (const uid of n.keys()) if (!o.has(uid)) diff.extraInNew.push(uid);
  const a = oldSide.counts;
  const b = newSide.counts;
  if (!ignoreCounts && (a?.total !== b?.total || a?.unread !== b?.unread)) {
    diff.countsDiff = { old: a ?? { total: null, unread: null }, new: b ?? { total: null, unread: null } };
  }
  for (const k of ['missingInNew', 'extraInNew', 'seenDiff', 'flaggedDiff'] as const)
    diff[k] = sorted(diff[k]);
  const clean =
    !diff.missingInNew.length && !diff.extraInNew.length && !diff.seenDiff.length && !diff.flaggedDiff.length;
  return clean && !diff.countsDiff ? null : diff;
}

export const LIVE_MESSAGES_SQL =
  'SELECT account_id, folder, uid, is_read, is_starred FROM messages WHERE is_deleted IS NOT TRUE';

type Snapshot = Map<string, Map<string, FolderSide>>; // account id -> folder path -> side

export async function snapshot(pool: Pick<pg.Pool, 'query'>): Promise<Snapshot> {
  const snap: Snapshot = new Map();
  const folder = (acc: string, path: string): FolderSide => {
    const folders = snap.get(acc) ?? new Map<string, FolderSide>();
    snap.set(acc, folders);
    const f = folders.get(path) ?? { msgs: [] };
    folders.set(path, f);
    return f;
  };
  for (const a of (await pool.query<{ id: string }>('SELECT id FROM email_accounts')).rows)
    folder(a.id, '').msgs = [];
  for (const r of (
    await pool.query<{
      account_id: string;
      path: string;
      total_count: number | null;
      unread_count: number | null;
    }>('SELECT account_id, path, total_count, unread_count FROM folders')
  ).rows) {
    folder(r.account_id, r.path).counts = { total: r.total_count, unread: r.unread_count };
  }
  const msgs = await pool.query<{
    account_id: string;
    folder: string;
    uid: string;
    is_read: boolean | null;
    is_starred: boolean | null;
  }>(LIVE_MESSAGES_SQL);
  for (const m of msgs.rows) {
    folder(m.account_id, m.folder).msgs.push({
      uid: Number(m.uid),
      seen: !!m.is_read,
      flagged: !!m.is_starred,
    });
  }
  for (const folders of snap.values()) folders.delete(''); // placeholder that made empty accounts appear
  return snap;
}

export type Report = { lines: string[]; differing: number; folders: number };

/** Accounts in `skip` (OAuth accounts the shadow does not run) are left out on both sides. */
export function compareSnapshots(
  oldS: Snapshot,
  newS: Snapshot,
  sample = 5,
  ignoreCounts = false,
  skip: ReadonlySet<string> = new Set(),
): Report {
  const lines: string[] = [];
  let differing = 0;
  let folders = 0;
  const show = (xs: number[]) =>
    `${xs.length} [${xs.slice(0, sample).join(',')}${xs.length > sample ? ',…' : ''}]`;
  for (const acc of [...new Set([...oldS.keys(), ...newS.keys()])].sort()) {
    if (skip.has(acc)) continue;
    const o = oldS.get(acc);
    const n = newS.get(acc);
    if (!o || !n) {
      differing++;
      lines.push(`${acc}  ACCOUNT missing in ${o ? 'new' : 'old'}`);
      continue;
    }
    for (const path of [...new Set([...o.keys(), ...n.keys()])].sort()) {
      folders++;
      const d = compareFolder(o.get(path) ?? { msgs: [] }, n.get(path) ?? { msgs: [] }, ignoreCounts);
      const fo = o.get(path);
      const fn = n.get(path);
      const presence = !fo ? ' (folder only in new)' : !fn ? ' (folder only in old)' : '';
      if (!d && !presence) continue;
      differing++;
      const parts: string[] = [];
      if (d?.missingInNew.length) parts.push(`missing_in_new=${show(d.missingInNew)}`);
      if (d?.extraInNew.length) parts.push(`extra_in_new=${show(d.extraInNew)}`);
      if (d?.seenDiff.length) parts.push(`seen_diff=${show(d.seenDiff)}`);
      if (d?.flaggedDiff.length) parts.push(`flagged_diff=${show(d.flaggedDiff)}`);
      if (d?.countsDiff) {
        const { old, new: nw } = d.countsDiff;
        parts.push(`counts old=${old.total}/${old.unread} new=${nw.total}/${nw.unread}`);
      }
      lines.push(`${acc}  ${path}${presence}  ${parts.join('  ')}`);
    }
  }
  return { lines, differing, folders };
}

// Read-only sessions: a typo here must not be able to write to either database.
const READ_ONLY = '-c default_transaction_read_only=on';

async function main(): Promise<number> {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: a plain script, not a turbo task
  const oldUrl = process.env.OLD_DATABASE_URL;
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: a plain script, not a turbo task
  const newUrl = process.env.NEW_DATABASE_URL;
  if (!oldUrl || !newUrl) {
    console.error('Set OLD_DATABASE_URL and NEW_DATABASE_URL.');
    return 2;
  }
  const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
  const sample = Number(arg('sample') ?? 5);
  const ignoreCounts = process.argv.includes('--ignore-counts');
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: a plain script, not a turbo task
  const skip = new Set((process.env.SKIP_ACCOUNTS ?? '').split(',').filter(Boolean));
  const oldPool = new pg.Pool({ connectionString: oldUrl, max: 1, options: READ_ONLY });
  const newPool = new pg.Pool({ connectionString: newUrl, max: 1, options: READ_ONLY });
  try {
    const [o, n] = await Promise.all([snapshot(oldPool), snapshot(newPool)]);
    const report = compareSnapshots(o, n, sample, ignoreCounts, skip);
    console.log(
      `${new Date().toISOString()} shadow-compare: ${o.size} old / ${n.size} new accounts, ${report.folders} folders${skip.size ? `, ${skip.size} skipped` : ''}`,
    );
    for (const l of report.lines) console.log(l);
    console.log(report.differing ? `DIFF: ${report.differing} folder(s) differ` : 'OK: no difference');
    return report.differing ? 1 : 0;
  } catch (err) {
    console.error('shadow-compare failed:', err);
    return 2;
  } finally {
    await Promise.allSettled([oldPool.end(), newPool.end()]);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();
