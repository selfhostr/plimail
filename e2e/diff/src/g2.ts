// `pnpm diff:g2`: the G2 gate (docs/PLAN.md) in one command. See e2e/README.md.
//   1. replay  the Playwright journey against NEW_BASE_URL (a fresh new backend) -> e2e/har/recordings/new.har.json
//   2. har     compare it with e2e/har/recordings/legacy.har.json
//   3. contract the contract differential: LEGACY_BASE_URL against NEW_CONTRACT_BASE_URL
// Reports in G2_OUT (e2e/diff/out): har.md, contract.md and g2.md (both, with the step results).
// Exit 0 when the journey is green and no difference is left unexplained, 1 otherwise, 2 on bad settings.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { explained } from '../explained.ts';
import { parseAliases } from './compare.ts';
import { defaultAliases, diffRecordings, readRecording, recordedLabUser } from './har.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const har = join(root, 'e2e/har');
type Step = 'replay' | 'har' | 'contract';
/** The replay's lab mailbox (lab #81): `legacy.har.json` is recorded on another one (u6, or u3 before). */
const NEW_LAB_USER = 'u7';
type Result = { step: Step; ok: boolean; summary: string };

function run(args: string[], env: Record<string, string>): number {
  const r = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
  return r.status ?? 1;
}

function main(): number {
  const e = process.env;
  const steps = (e.G2_STEPS ?? 'replay,har,contract').split(',').map((s) => s.trim()) as Step[];
  const newUrl = e.NEW_BASE_URL;
  const contractNewUrl = e.NEW_CONTRACT_BASE_URL || newUrl;
  const legacyUrl = e.LEGACY_BASE_URL || 'http://localhost:13000';
  const out = resolve(root, e.G2_OUT || 'e2e/diff/out');
  if ((steps.includes('replay') && !newUrl) || (steps.includes('contract') && !contractNewUrl)) {
    console.error('Set NEW_BASE_URL (the new backend, fresh for the journey). See e2e/README.md.');
    return 2;
  }
  mkdirSync(out, { recursive: true });
  const results: Result[] = [];
  const sections: string[] = [];
  const legacyHar = join(har, 'recordings/legacy.har.json');
  const newHar = join(har, 'recordings/new.har.json');
  const labUser = e.LAB_USER || NEW_LAB_USER;

  if (steps.includes('replay')) {
    const raw = join(har, e.HAR_RAW_DIR || 'recordings/raw', 'journey.har');
    rmSync(raw, { force: true });
    rmSync(newHar, { force: true });
    const code = run(['--filter', '@plimail/e2e-har', 'exec', 'playwright', 'test'], {
      BASE_URL: newUrl ?? '',
      LAB_USER: labUser,
    });
    let summary = code === 0 ? 'journey green' : `journey failed (exit ${code})`;
    if (existsSync(raw)) {
      const norm = run(['--filter', '@plimail/e2e-har', 'normalize'], { RECORDING_NAME: 'new' });
      if (norm !== 0) summary += ', normalizing the recording failed';
    } else summary += ', nothing recorded';
    results.push({ step: 'replay', ok: code === 0, summary });
  }

  if (steps.includes('har')) {
    if (!existsSync(newHar)) {
      results.push({ step: 'har', ok: false, summary: `no ${newHar}: run the replay first` });
    } else {
      const legacy = readRecording(legacyHar);
      const aliases = parseAliases(e.G2_ALIASES ?? defaultAliases(labUser, recordedLabUser(legacy)));
      const result = diffRecordings(legacy, readRecording(newHar), {
        rules: explained,
        aliases,
        labels: {
          legacy: 'e2e/har/recordings/legacy.har.json',
          new: `replay on ${newUrl ?? 'the new backend'}`,
        },
      });
      writeFileSync(join(out, 'har.md'), result.markdown);
      sections.push(result.markdown);
      results.push({
        step: 'har',
        ok: result.unexplained === 0,
        summary: `${result.unexplained} unexplained, ${result.differences.length - result.unexplained} explained`,
      });
    }
  }

  if (steps.includes('contract')) {
    const report = join(out, 'contract.md');
    rmSync(report, { force: true });
    const code = run(['--filter', '@plimail/e2e-contract', 'test:diff'], {
      CONTRACT_BASE_URL: legacyUrl,
      CONTRACT_NEW_BASE_URL: contractNewUrl ?? '',
      CONTRACT_DIFF_REPORT: report,
    });
    const markdown = existsSync(report) ? readFileSync(report, 'utf8') : '';
    if (markdown) sections.push(markdown);
    const unexplained = /\| unexplained differences \| (\d+) \|/.exec(markdown)?.[1];
    results.push({
      step: 'contract',
      ok: code === 0,
      summary: markdown ? `${unexplained} unexplained (exit ${code})` : `no report (exit ${code})`,
    });
  }

  const ok = results.every((r) => r.ok);
  const summary = [
    `# G2 differential: ${ok ? 'pass' : 'fail'}`,
    '',
    '| step | result | |',
    '| --- | --- | --- |',
    ...results.map((r) => `| ${r.step} | ${r.ok ? 'ok' : 'fail'} | ${r.summary} |`),
    '',
    ...sections,
  ].join('\n');
  writeFileSync(join(out, 'g2.md'), summary);
  process.stdout.write(
    `\n${summary
      .split('\n')
      .slice(0, results.length + 5)
      .join('\n')}\nReports: ${out}\n`,
  );
  return ok ? 0 : 1;
}

process.exitCode = main();
