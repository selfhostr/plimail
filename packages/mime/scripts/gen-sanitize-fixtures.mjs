// One-off: runs the OLD backend's sanitizer (github.com/laupernoe/plimail, backend/src/services/
// emailSanitizer.js) over src/sanitize/fixtures/corpus.json and writes what it produced to
// src/sanitize/fixtures/expected.json, which sanitize.differential.test.ts compares against.
// Not run in CI. Rerun it only when the corpus changes.
//
// The old module needs sanitize-html and parse5 beside it. In a scratch copy, never in the old
// repository itself:
//
//   mkdir -p /tmp/oldsan/src/services
//   cp <old>/backend/src/services/{emailSanitizer,logger}.js /tmp/oldsan/src/services/
//   echo '{"type":"module","dependencies":{"sanitize-html":"2.18.1","parse5":"8.0.1"}}' > /tmp/oldsan/package.json
//   docker run --rm -v /tmp/oldsan:/old -w /old node:22 npm i --ignore-scripts
//   docker run --rm -u "$(id -u):$(id -g)" -v /tmp/oldsan:/old -v "$PWD:/w" -w /w node:22 \
//     node scripts/gen-sanitize-fixtures.mjs /old/src/services/emailSanitizer.js
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [, , modulePath] = process.argv;
if (!modulePath) {
  console.error('usage: node scripts/gen-sanitize-fixtures.mjs <path to old emailSanitizer.js>');
  process.exit(2);
}
const old = await import(pathToFileURL(modulePath).href);

// The same proxy URL shape the old routes/mail.js imageProxyPath writes, with a fixed message id.
const toProxy = (raw, width) =>
  `/api/mail/messages/00000000-0000-0000-0000-000000000000/image?u=${encodeURIComponent(raw)}${width ? `&w=${width}` : ''}`;

const corpus = JSON.parse(
  readFileSync(new URL('../src/sanitize/fixtures/corpus.json', import.meta.url), 'utf8'),
);
const expected = {};
for (const { name, html, draft, compose } of corpus) {
  const sanitized = old.sanitizeEmail(html, { preserveDraftSignature: Boolean(draft) });
  const stats = {};
  const entry = {
    sanitized,
    blocked: old.blockRemoteImages(sanitized),
    hasRemoteImages: old.hasRemoteImages(sanitized),
    proxied: old.proxyRemoteImages(sanitized, toProxy, stats),
    trackers: stats.trackers,
    refs: [...old.remoteImageRefs(sanitized)],
    split: old.splitDarkScheme(sanitized),
  };
  if (compose) {
    entry.composeBody = old.sanitizeComposeBody(html);
    entry.signature = old.sanitizeSignature(html);
  }
  expected[name] = entry;
}
writeFileSync(
  new URL('../src/sanitize/fixtures/expected.json', import.meta.url),
  `${JSON.stringify(expected, null, 1)}\n`,
);
console.log(`${Object.keys(expected).length} cases written`);
