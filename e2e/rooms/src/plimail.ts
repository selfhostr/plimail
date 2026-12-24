import { type APIRequestContext, type Page, request } from '@playwright/test';

// Setup of the real-Plimail scenario: an instance admin, one organisation, three members. Everything goes through the
// documented API (specs/api/admin.md, chat.md, chat-rooms.md); only the call itself is driven from the UI.

export const BASE_URL = process.env.PLIMAIL_URL ?? 'http://localhost:3000';
const ADMIN_USER = process.env.PLIMAIL_ADMIN_USER ?? 'rooms-root';
const ADMIN_PASSWORD = process.env.PLIMAIL_ADMIN_PASSWORD ?? 'rooms-test-password-1';
export const PASSWORD = 'rooms-test-password-2';

const HEADERS = { 'X-Requested-With': 'Plimail', 'Content-Type': 'application/json' };

export async function api(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: BASE_URL, extraHTTPHeaders: HEADERS });
}

/** Signs the admin in; on a fresh database the first registration makes the instance admin. */
export async function adminSession(): Promise<APIRequestContext> {
  const a = await api();
  const body = { username: ADMIN_USER, password: ADMIN_PASSWORD };
  let res = await a.post('/api/auth/login', { data: body });
  if (!res.ok())
    res = await a.post('/api/auth/register', {
      // SETUP_CODE of stack.yml and stack.dev.yml.
      data: { ...body, setupCode: process.env.SETUP_CODE ?? 'lab-setup-code' },
    });
  if (!res.ok()) throw new Error(`cannot sign the instance admin in or register it: ${res.status()}`);
  return a;
}

export type Member = { username: string; id: string; api: APIRequestContext };

/** One new organisation with `names` as members (the first one admin of the organisation) and one outsider. */
export async function seedOrg(tag: string, names: string[]) {
  const admin = await adminSession();
  const org = (await (await admin.post('/api/admin/chat/orgs', { data: { name: `rooms ${tag}` } })).json())
    .org as {
    id: string;
  };
  const make = async (name: string): Promise<{ username: string; id: string }> => {
    const username = `${name}-${tag}`;
    const res = await admin.post('/api/admin/users', { data: { username, password: PASSWORD } });
    if (!res.ok()) throw new Error(`createUser ${username}: ${res.status()} ${await res.text()}`);
    return { username, id: (await res.json()).user.id as string };
  };
  const members: Member[] = [];
  for (const [i, n] of names.entries()) {
    const u = await make(n);
    const set = await admin.put(`/api/admin/chat/orgs/${org.id}/members/${u.id}`, {
      data: { role: i === 0 ? 'admin' : 'member' },
    });
    if (!set.ok()) throw new Error(`setMember ${u.username}: ${set.status()}`);
    const a = await api();
    const login = await a.post('/api/auth/login', { data: { username: u.username, password: PASSWORD } });
    if (!login.ok()) throw new Error(`login ${u.username}: ${login.status()}`);
    members.push({ ...u, api: a });
  }
  const o = await make('outsider');
  const outsiderApi = await api();
  await outsiderApi.post('/api/auth/login', { data: { username: o.username, password: PASSWORD } });
  return { admin, org, members, outsider: { ...o, api: outsiderApi } as Member };
}

export async function signInUi(page: Page, username: string) {
  await page.goto('/');
  await page.locator('input[autocomplete^=username]').fill(username);
  await page.locator('input[autocomplete=current-password]').fill(PASSWORD);
  await page.locator('button[type=submit]').click();
  await page.waitForURL((u) => !/\/login/.test(u.pathname), { timeout: 60_000 });
}

/** Keeps every RTCPeerConnection of the page so the test can read getStats() of what the app really receives. */
export const PC_HOOK = () => {
  const w = window as unknown as { __pcs: RTCPeerConnection[] };
  w.__pcs = [];
  const Orig = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Orig {
    constructor(cfg?: RTCConfiguration) {
      super(cfg);
      w.__pcs.push(this);
    }
  } as typeof RTCPeerConnection;
};

export type Received = {
  audioBytes: number;
  audioEnergy: number;
  audioLevel: number;
  videoBytes: number;
  framesDecoded: number;
  /** Video streams that have decoded a frame. */
  videoStreams: number;
  pair: string | null;
};

export async function received(page: Page): Promise<Received> {
  return page.evaluate(async () => {
    const out = {
      audioBytes: 0,
      audioEnergy: 0,
      audioLevel: 0,
      videoBytes: 0,
      framesDecoded: 0,
      videoStreams: 0,
      pair: null as string | null,
    };
    for (const pc of (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs ?? []) {
      const report = await pc.getStats();
      for (const s of report.values()) {
        if (s.type === 'inbound-rtp' && s.kind === 'audio') {
          out.audioBytes += s.bytesReceived ?? 0;
          out.audioEnergy += s.totalAudioEnergy ?? 0;
          out.audioLevel = Math.max(out.audioLevel, s.audioLevel ?? 0);
        }
        if (s.type === 'inbound-rtp' && s.kind === 'video') {
          out.videoBytes += s.bytesReceived ?? 0;
          out.framesDecoded += s.framesDecoded ?? 0;
          if ((s.framesDecoded ?? 0) > 0) out.videoStreams += 1;
        }
        if (s.type === 'transport' && s.selectedCandidatePairId) {
          const local = report.get(report.get(s.selectedCandidatePairId)?.localCandidateId);
          if (local) out.pair = local.protocol;
        }
      }
    }
    return out;
  });
}
