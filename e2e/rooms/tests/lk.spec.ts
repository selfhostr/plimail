import { expect, test } from '@playwright/test';
import { RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import { LK_HTTP_URL, LK_KEY, LK_SECRET, LK_WS_URL } from '../src/env.ts';
import { Peer, sleep, startPeerServer } from '../src/peers.ts';
import { meshAndShare } from '../src/scenario.ts';
import { startSink } from '../src/sink.ts';
import { joinToken } from '../src/tokens.ts';

// The LiveKit of lab/livekit/compose.yml alone, tokens signed here as the Plimail API signs them.
const roomName = () => `org1.room-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const admin = new RoomServiceClient(LK_HTTP_URL, LK_KEY, LK_SECRET);

test('three people hear each other, one shares the screen, a removed person is out, webhooks are signed', async ({
  browser,
}) => {
  const sink = await startSink();
  const room = roomName();
  const { server, peers } = await meshAndShare(browser, room, 'udp');
  try {
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];

    // A manager takes carol out.
    await admin.removeParticipant(room, 'carol');
    await expect.poll(async () => (await carol.state()).connection, { timeout: 20_000 }).toBe('disconnected');
    expect((await carol.state()).log.some((l) => l.ev === 'disconnected')).toBe(true);
    for (const p of [alice, bob]) {
      await expect
        .poll(async () => (await p.state()).remotes.includes('carol'), { timeout: 20_000 })
        .toBe(false);
      const stats = await p.stats();
      expect(stats.video.length, `${p.name} no longer has carol's screen`).toBe(0);
    }
    const left = (await admin.listParticipants(room)).map((p) => p.identity).sort();
    expect(left).toEqual(['alice', 'bob']);

    // Webhooks: every one verified (signature and body hash), joins and the screen track seen.
    await expect
      .poll(() => sink.events.filter((e) => e.event === 'participant_left').length, { timeout: 20_000 })
      .toBeGreaterThan(0);
    expect(sink.rejected).toBe(0);
    const joined = sink.events
      .filter((e) => e.event === 'participant_joined' && e.room?.name === room)
      .map((e) => e.participant?.identity)
      .sort();
    expect(joined).toEqual(['alice', 'bob', 'carol']);
    const screens = sink.events.filter(
      (e) => e.event === 'track_published' && e.track?.source === TrackSource.SCREEN_SHARE,
    );
    expect(screens.length).toBeGreaterThan(0);
    // The same token is still valid until it expires: LiveKit lets carol back. This is why the API re-checks access
    // on every participant_joined (spec, Join tokens). Recorded, not asserted.
    test
      .info()
      .annotations.push({ type: 'note', description: 'a removed person can reconnect on a live token' });
  } finally {
    await Promise.all(peers.map((p) => p.close()));
    await server.close();
    await sink.close();
  }
});

test('tokens without rights are refused', async ({ browser }) => {
  const server = await startPeerServer();
  const room = roomName();
  const p = await Peer.open(browser, server.url, 'x');
  try {
    const refuses = async (token: string, why: string) => {
      await expect(p.join(LK_WS_URL, token, false), why).rejects.toThrow();
      await p.leave();
    };
    await refuses(
      await joinToken({ room, identity: 'u1', secret: 'another-secret-0123456789-abcdefghijk' }),
      'wrong secret',
    );
    await refuses(await joinToken({ room, identity: 'u2', ttl: -60 }), 'expired');
    await refuses(await joinToken({ room, identity: 'u3', grant: { roomJoin: false } }), 'no roomJoin');
    await refuses('not.a.token', 'garbage');
    // A valid token for another room does not open this one, and cannot be moved to it: the room is inside the JWT.
    // Joined, it lands in its own room only.
    const other = roomName();
    await p.join(LK_WS_URL, await joinToken({ room: other, identity: 'u4' }), false);
    expect((await admin.listParticipants(room)).length).toBe(0);
    expect((await admin.listParticipants(other)).map((x) => x.identity)).toEqual(['u4']);
    await p.leave();

    // Rights inside a valid token: the camera is not granted, a screen is; no publish at all; no admin API.
    await p.join(LK_WS_URL, await joinToken({ room, identity: 'u5' }), false);
    await p.camera().catch(() => {});
    await sleep(1500);
    const pubs = (await admin.listParticipants(room)).find((x) => x.identity === 'u5')?.tracks ?? [];
    expect(pubs.filter((t) => t.source === TrackSource.CAMERA)).toHaveLength(0);
    await p.leave();

    await p.join(LK_WS_URL, await joinToken({ room, identity: 'u6', grant: { canPublish: false } }), false);
    await p.page.evaluate(() => (window as any).peer.mic(true)).catch(() => {});
    await sleep(1500);
    const silent = (await admin.listParticipants(room)).find((x) => x.identity === 'u6');
    expect(silent?.tracks ?? []).toHaveLength(0);
    await p.leave();

    // The join token is no admin credential: the server API refuses it.
    const tokenOnly = await joinToken({ room, identity: 'u7' });
    const res = await fetch(`${LK_HTTP_URL}/twirp/livekit.RoomService/ListParticipants`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokenOnly}`, 'content-type': 'application/json' },
      body: JSON.stringify({ room }),
    });
    expect(res.ok).toBe(false);
  } finally {
    await p.close();
    await server.close();
  }
});

test('no token, no room: LiveKit creates a room only for a valid token', async () => {
  const before = (await admin.listRooms()).length;
  const res = await fetch(`${LK_HTTP_URL}/rtc/validate?access_token=nope`);
  expect(res.ok).toBe(false);
  expect((await admin.listRooms()).length).toBe(before);
});
