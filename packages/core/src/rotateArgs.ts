export type RotateArgs = { dryRun: boolean; format: 'v1' | 'v2'; batchSize: number };

/** Command line of scripts/rotate-encryption-key.ts. Throws with a usage message on anything else. */
export function parseRotateArgs(argv: readonly string[]): RotateArgs {
  const args: RotateArgs = { dryRun: false, format: 'v1', batchSize: 500 };
  for (const a of argv) {
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--format=v1' || a === '--format=v2') args.format = a.slice(9) as 'v1' | 'v2';
    else if (/^--batch-size=[1-9]\d{0,5}$/.test(a)) args.batchSize = Number(a.slice(13));
    else
      throw new Error(
        `unknown argument ${a}\nusage: rotate-encryption-key [--dry-run] [--format=v1|v2] [--batch-size=N]`,
      );
  }
  return args;
}
