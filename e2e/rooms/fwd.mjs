// Makes http://localhost:3000 in the test container reach the API container (run-stack.sh): the app only accepts
// plain http on localhost, and the tests restart the API container, which a shared network namespace would not survive.
import net from 'node:net';

const target = process.env.FWD_TARGET ?? 'plimail';
net
  .createServer((c) => {
    const u = net.connect(3000, target);
    c.pipe(u).pipe(c);
    u.on('error', () => c.destroy());
    c.on('error', () => u.destroy());
  })
  .listen(3000, '::');
