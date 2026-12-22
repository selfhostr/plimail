// Port forwarders inside the test container (run-stack.sh, run-long.sh): the app only accepts plain http on
// localhost, so `localhost:<port>` has to reach the API and LiveKit containers by name.
//   FWD="3399:plimail:3000,27880:livekit:7880"   (default: 3000:plimail:3000)
import net from 'node:net';

for (const spec of (process.env.FWD ?? `3000:${process.env.FWD_TARGET ?? 'plimail'}:3000`).split(',')) {
  const [port, host, target] = spec.split(':');
  net
    .createServer((c) => {
      const u = net.connect(Number(target), host);
      c.pipe(u).pipe(c);
      u.on('error', () => c.destroy());
      c.on('error', () => u.destroy());
    })
    .listen(Number(port), '::');
}
