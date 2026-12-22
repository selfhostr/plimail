import { type Browser, expect, test } from '@playwright/test';
import { LK_WS_URL } from './env.ts';
import { Peer, sample, sleep, startPeerServer } from './peers.ts';
import { joinToken } from './tokens.ts';

/**
 * Three people join one room with a microphone each; everyone really receives the audio of the other two, then one
 * shares the screen and the two others decode its frames. Used over UDP and again with UDP blocked.
 */
export async function meshAndShare(browser: Browser, roomName: string, expectedIce: 'udp' | 'tcp') {
  const server = await startPeerServer();
  const names = ['alice', 'bob', 'carol'] as const;
  const peers = await Promise.all(names.map((n) => Peer.open(browser, server.url, n)));
  try {
    await Promise.all(
      peers.map(async (p) => p.join(LK_WS_URL, await joinToken({ room: roomName, identity: p.name }))),
    );
    for (const p of peers) {
      await expect.poll(async () => (await p.state()).remotes.length, { timeout: 30_000 }).toBe(2);
      // Both remote microphones subscribed and flowing.
      await expect.poll(async () => (await p.stats()).audio.length, { timeout: 30_000 }).toBe(2);
    }

    // Audio: bytes grow, energy grows and the level is above silence, for each of the two others, at each peer.
    for (const p of peers) {
      const { first, last, maxLevel } = await sample(p, 4000);
      for (const other of names.filter((n) => n !== p.name)) {
        const a = first.audio.find((r) => r.identity === other);
        const b = last.audio.find((r) => r.identity === other);
        expect(a && b, `${p.name} has an audio track from ${other}`).toBeTruthy();
        expect(b!.bytes, `${p.name} bytes from ${other}`).toBeGreaterThan(a!.bytes);
        expect(b!.energy, `${p.name} energy from ${other}`).toBeGreaterThan(0);
        expect(maxLevel[other] ?? 0, `${p.name} audio level of ${other}`).toBeGreaterThan(0.001);
      }
      const kbps = (r: { bytes: number }[], r0: { bytes: number }[]) =>
        Math.round(
          ((r.reduce((n, x) => n + x.bytes, 0) - r0.reduce((n, x) => n + x.bytes, 0)) * 8) /
            4 /
            1000 /
            r.length,
        );
      test.info().annotations.push({
        type: 'measure',
        description: `${p.name}: audio ${kbps(last.audio, first.audio)} kbps per received microphone`,
      });
      expect(last.pair?.local, `${p.name} selected ICE pair`).toBe(expectedIce);
    }

    // Screen: carol shares; alice and bob receive it and keep decoding frames.
    const carol = peers[2]!;
    await carol.share();
    for (const viewer of peers.slice(0, 2)) {
      await expect.poll(async () => (await viewer.stats()).video.length, { timeout: 30_000 }).toBe(1);
      await expect
        .poll(async () => (await viewer.stats()).video[0]?.framesDecoded ?? 0, { timeout: 30_000 })
        .toBeGreaterThan(0);
      const before = (await viewer.stats()).video[0]!;
      await sleep(3000);
      const after = (await viewer.stats()).video[0]!;
      expect(after.bytes, `${viewer.name} screen bytes`).toBeGreaterThan(before.bytes);
      expect(after.framesDecoded, `${viewer.name} screen frames`).toBeGreaterThan(before.framesDecoded);
      test.info().annotations.push({
        type: 'measure',
        description: `${viewer.name}: screen ${Math.round(((after.bytes - before.bytes) * 8) / 3 / 1000)} kbps, ${after.width}px wide`,
      });
      expect(after.width).toBeGreaterThan(0);
      expect(after.identity).toBe('carol');
    }
    return { server, peers, names };
  } catch (e) {
    await Promise.all(peers.map((p) => p.close()));
    await server.close();
    throw e;
  }
}
