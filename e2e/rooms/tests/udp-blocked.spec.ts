import { test } from '@playwright/test';
import { meshAndShare } from '../src/scenario.ts';

// Same scenario as lk.spec.ts, but run by run-lab.sh after it dropped all outgoing UDP (but DNS) of the test
// container: the media must flow over TCP (selected ICE pair `tcp`).
test('with UDP blocked, audio and screen still flow over TCP', async ({ browser }) => {
  test.skip(process.env.UDP_BLOCKED !== '1', 'run through run-lab.sh, which blocks UDP first');
  test.setTimeout(240_000);
  const { peers, server } = await meshAndShare(browser, `org1.tcp-${Date.now().toString(36)}`, 'tcp');
  await Promise.all(peers.map((p) => p.close()));
  await server.close();
});
