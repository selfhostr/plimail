import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { freePorts, LOOP_RESOLUTION_MS, lagMs } from './probe.ts';

describe('freePorts', () => {
  it('gives distinct ports that can be listened on', async () => {
    const ports = await freePorts(2);
    expect(new Set(ports).size).toBe(2);
    for (const port of ports) {
      const server = createServer();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve());
      });
      await new Promise((r) => server.close(r));
    }
  });
});

describe('lagMs', () => {
  it('takes the histogram resolution off and never goes below zero', () => {
    expect(lagMs((LOOP_RESOLUTION_MS + 2.5) * 1e6)).toBe(2.5);
    expect(lagMs(LOOP_RESOLUTION_MS * 1e6)).toBe(0);
    expect(lagMs(0)).toBe(0);
  });
});
