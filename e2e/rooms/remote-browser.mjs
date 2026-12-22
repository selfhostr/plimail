// A browser the test can cut off from the network: launched as its own uid inside a host-network container, so a
// firewall rule on that uid (and only that uid) blocks the app and LiveKit ports while the others keep working.
// Prints the ws endpoint; used by run-long.sh.
import { chromium } from 'playwright';

const server = await chromium.launchServer({
  host: '127.0.0.1',
  port: 3010,
  wsPath: 'remote',
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--auto-select-desktop-capture-source=Entire screen',
  ],
});
console.log(`READY ${server.wsEndpoint()}`);
