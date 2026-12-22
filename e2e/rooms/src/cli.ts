// Two commands for a manual test next to the real stack (run-dev.sh up, then `. ./.dev.env`):
//   node src/cli.ts seed [tag]                      new org with ana, ben, cleo (+ an outsider) and one voice room; prints JSON
//   node src/cli.ts join <username> <room name> [minutes]   one Chromium participant (fake microphone) in that room
// Passwords are PASSWORD from plimail.ts. Run from e2e/rooms.
import { chromium } from '@playwright/test';
import { Person } from './person.ts';
import { PASSWORD, seedOrg } from './plimail.ts';

const [cmd, a, b, c] = process.argv.slice(2);

if (cmd === 'seed') {
  const tag = a ?? Date.now().toString(36);
  const org = await seedOrg(tag, ['ana', 'ben', 'cleo']);
  const [ana] = org.members;
  const name = `room ${tag}`;
  if (!ana) throw new Error('no user seeded');
  const res = await ana.api.post('/api/chat/rooms', { data: { name, access: 'org', memberIds: [] } });
  const room = ((await res.json()) as { room: { id: string } }).room;
  console.log(
    JSON.stringify(
      {
        url: process.env.PLIMAIL_URL,
        password: PASSWORD,
        users: [...org.members, org.outsider].map((m) => m.username),
        room: { name, id: room.id },
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (cmd === 'join' && a && b) {
  const browser = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const p = await Person.open(browser, { username: a, id: '', api: undefined as never });
  await p.join(b);
  console.log(`${a} is in "${b}"`);
  await new Promise((ok) => setTimeout(ok, Number(c ?? 10) * 60_000));
  await browser.close();
  process.exit(0);
}

console.error('usage: node src/cli.ts seed [tag] | join <username> <room name> [minutes]');
process.exit(2);
