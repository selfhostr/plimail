import { describe, expect, it } from 'vitest';
import { parseRotateArgs } from './rotateArgs.ts';

describe('parseRotateArgs', () => {
  it('defaults to a real run in v1, by 500', () => {
    expect(parseRotateArgs([])).toEqual({ dryRun: false, format: 'v1', batchSize: 500 });
  });
  it('reads the options', () => {
    expect(parseRotateArgs(['--dry-run', '--format=v2', '--batch-size=50'])).toEqual({
      dryRun: true,
      format: 'v2',
      batchSize: 50,
    });
  });
  it.each([['--format=v3'], ['--batch-size=0'], ['--dryrun'], ['extra']])('refuses %s', (a) => {
    expect(() => parseRotateArgs([a])).toThrow(/usage/);
  });
});
