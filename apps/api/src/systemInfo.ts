// Version and update check of specs/api/system.md. The browser never talks to the release feed: the
// server asks it at most once per window and keeps the last good answer when a check fails.
import { readBounded } from './boundedBody.ts';
import { envFlag } from './config.ts';

export type UpdateStatus = {
  current: string;
  latest: string | null;
  url?: string;
  updateAvailable: boolean;
  disabled: boolean;
};

export interface SystemInfo {
  version: string;
  /** The build commit, `dev` when the build did not set it. */
  sha: string;
  /** `HEALTH_TOKEN`: a bearer token that unlocks the per-account health detail for a monitor. Unset: off. */
  healthToken?: string;
  /** Never rejects. */
  updateStatus(): Promise<UpdateStatus>;
}

const TTL_MS = 6 * 60 * 60 * 1000;
const FAIL_BACKOFF_MS = 15 * 60 * 1000;

function parseVersion(v: string): [number, number, number] | null {
  const m = v
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return (a[i] as number) > (b[i] as number);
  }
  return false;
}

/** Shortest `HEALTH_TOKEN` accepted: it is a password that anyone on the network may try to guess. */
export const HEALTH_TOKEN_MIN_LENGTH = 32;

export type SystemInfoOptions = {
  version: string;
  sha?: string;
  /** `owner/name` of the GitHub repository whose latest release is checked. */
  repo?: string;
  disabled?: boolean;
  healthToken?: string;
  fetch?: typeof fetch;
  now?: () => number;
};

export function createSystemInfo(opts: SystemInfoOptions): SystemInfo {
  if (opts.healthToken !== undefined && opts.healthToken.length < HEALTH_TOKEN_MIN_LENGTH) {
    throw new Error(
      `HEALTH_TOKEN is too short (${opts.healthToken.length} characters): use at least ${HEALTH_TOKEN_MIN_LENGTH}, e.g. the output of \`openssl rand -hex 32\`, or unset it to turn the token off`,
    );
  }
  const repo = (opts.repo ?? 'selfhostr/plimail').replace(/[^\w./-]/g, '');
  const releasesUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const releasesPage = `https://github.com/${repo}/releases`;
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  let cache: { latest: string | null; url: string | null } = { latest: null, url: null };
  let nextCheck = 0;

  async function refresh() {
    const res = await doFetch(releasesUrl, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'plimail-update-check' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`release feed answered ${res.status}`);
    const data = JSON.parse((await readBounded(res, 1024 * 1024)).toString('utf8')) as {
      tag_name?: unknown;
      html_url?: unknown;
    };
    const tag = String(data.tag_name ?? '')
      .trim()
      .replace(/^v/i, '');
    return { latest: tag || null, url: typeof data.html_url === 'string' ? data.html_url : null };
  }

  return {
    version: opts.version,
    sha: opts.sha || 'dev',
    healthToken: opts.healthToken || undefined,
    async updateStatus() {
      if (opts.disabled) {
        return { current: opts.version, latest: null, updateAvailable: false, disabled: true };
      }
      try {
        const t = now();
        if (t >= nextCheck) {
          // The window is reserved first, so concurrent calls do not all refetch.
          nextCheck = t + TTL_MS;
          try {
            cache = await refresh();
          } catch {
            nextCheck = t + FAIL_BACKOFF_MS;
          }
        }
        return {
          current: opts.version,
          latest: cache.latest,
          url: cache.url ?? releasesPage,
          updateAvailable: cache.latest ? isNewer(cache.latest, opts.version) : false,
          disabled: false,
        };
      } catch {
        return { current: opts.version, latest: null, updateAvailable: false, disabled: false };
      }
    },
  };
}

export function systemInfoFromEnv(env: Record<string, string | undefined>): SystemInfo {
  return createSystemInfo({
    version: env.APP_VERSION || '0.1.0',
    sha: env.BUILD_SHA,
    repo: env.UPDATE_CHECK_REPO,
    disabled: envFlag(env.UPDATE_CHECK_DISABLED, 'words'),
    healthToken: env.HEALTH_TOKEN?.trim() || undefined,
  });
}
