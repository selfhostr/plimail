import { OtherClient } from './otherClient.ts';
import { seed } from './seed.ts';

const usage = `usage:
  seed [user] [bulkCount]
  other-client add <folder> <subject> [flag...]
  other-client flag <folder> <uid> <+flag|-flag>...
  other-client move <folder> <uid> <destination>
  other-client expunge <folder> <uid>`;

const [cmd, sub, ...rest] = process.argv.slice(2);

if (cmd === 'seed') {
  const bulk = rest[0] === undefined ? undefined : Number(rest[0]);
  const res = await seed({ ...(sub ? { user: sub } : {}), ...(bulk === undefined ? {} : { bulk }) });
  console.log(`seeded INBOX=${res.inbox} Bulk=${res.bulk}`);
} else if (cmd === 'other-client' && sub) {
  const c = await OtherClient.open();
  try {
    const [folder = '', a = '', b = ''] = rest;
    if (sub === 'add') {
      const raw = `From: other@example.test\r\nTo: u1@lab.test\r\nSubject: ${a}\r\nMessage-ID: <${Date.now()}@lab.test>\r\n\r\nSent by the other client.\r\n`;
      console.log(`uid ${await c.add(folder, raw, rest.slice(2))}`);
    } else if (sub === 'flag') {
      const flags = rest.slice(2);
      await c.flag(
        folder,
        Number(a),
        [b, ...flags].filter((f) => f.startsWith('+')).map((f) => f.slice(1)),
        [b, ...flags].filter((f) => f.startsWith('-')).map((f) => f.slice(1)),
      );
    } else if (sub === 'move') console.log(`new uid ${await c.move(folder, Number(a), b)}`);
    else if (sub === 'expunge') await c.expunge(folder, Number(a));
    else console.error(usage);
  } finally {
    await c.close();
  }
} else {
  console.error(usage);
  process.exitCode = 1;
}
