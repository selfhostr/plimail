import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { normalizeHar } from './normalize.ts';

// Usage: node src/normalize-cli.ts [raw.har] [out.har.json]   (env: RECORDING_NAME, E2E_PASSWORD, E2E_TOTP_SECRET)
const name = process.env.RECORDING_NAME ?? 'legacy';
const input = process.argv[2] ?? path.join(config.rawDir, 'journey.har');
const output = process.argv[3] ?? path.join('recordings', `${name}.har.json`);

const raw = JSON.parse(fs.readFileSync(input, 'utf8'));
const normalized = normalizeHar(raw, {
  secrets: [config.password, process.env.E2E_TOTP_SECRET ?? ''],
  dropAborted: true,
});
const text = `${JSON.stringify(normalized, null, 2)}\n`;

// Last line of defence: nothing that looks like a credential may reach a committed file.
const leaks = [
  /set-cookie/i,
  /"cookie"/i,
  /connect\.sid/i,
  new RegExp(config.password.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
];
for (const re of leaks) {
  if (re.test(text)) throw new Error(`refusing to write ${output}: matches ${re}`);
}
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, text);
console.log(
  `${output}: ${normalized && (normalized as { log: { entries: unknown[] } }).log.entries.length} entries`,
);
