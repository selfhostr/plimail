// Compares two normalized HAR recordings of the journey (e2e/har) and writes a Markdown report.
//   node src/cli.ts <legacy.har.json> <new.har.json> [--out report.md] [--alias u5=u3,...]
// Exit 0 when every difference is explained by explained.ts, 1 when one is not, 2 when it could not run.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { explained } from '../explained.ts';
import { parseAliases } from './compare.ts';
import { diffRecordings, readRecording } from './har.ts';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function main(): number {
  const [legacyPath, newPath] = process.argv
    .slice(2)
    .filter((a, i, all) => !a.startsWith('--') && !all[i - 1]?.startsWith('--'));
  if (!legacyPath || !newPath) {
    console.error(
      'usage: node src/cli.ts <legacy.har.json> <new.har.json> [--out report.md] [--alias u5=u3]',
    );
    return 2;
  }
  try {
    const result = diffRecordings(readRecording(legacyPath), readRecording(newPath), {
      rules: explained,
      aliases: parseAliases(arg('alias')),
      labels: { legacy: legacyPath, new: newPath },
    });
    const out = arg('out');
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, result.markdown);
    }
    process.stdout.write(result.markdown);
    return result.unexplained > 0 ? 1 : 0;
  } catch (error) {
    console.error(`compare failed: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

process.exitCode = main();
