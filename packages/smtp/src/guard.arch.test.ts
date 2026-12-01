import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

// Architecture: `guard.ts` is the only code of the repository that makes a nodemailer transport, so
// SMTP_DISABLED cannot be walked around (specs/api/mail-send.md, "Sending switched off"). Anything else
// that would open SMTP itself (a runtime import of nodemailer or of its SMTP connection, a
// `createTransport` call on it) fails here. Type-only imports are fine: they vanish at run time.

const ROOT = join(import.meta.dirname, '..', '..', '..');
const GUARD = ['packages', 'smtp', 'src', 'guard.ts'].join('/');
const SELF = ['packages', 'smtp', 'src', 'guard.arch.test.ts'].join('/');
/** `lab/` (laupernoe's) checks the lab's own Mailpit from its tests; it is never part of the server. */
const SKIPPED_DIRS = new Set(['node_modules', '.git', '.worktrees', '.turbo', 'dist', 'coverage', 'lab']);
const CODE = /\.(?:[cm]?[jt]s|tsx|jsx|svelte)$/;

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) yield* files(join(dir, entry.name));
    } else if (CODE.test(entry.name)) {
      yield join(dir, entry.name);
    }
  }
}

const RULES: Array<[string, RegExp]> = [
  // `import nodemailer from 'nodemailer'`, `import { createTransport } from 'nodemailer/...'`, ...
  ['runtime import of nodemailer', /^\s*import\s+(?!type\b)[^;]*?\bfrom\s*['"]nodemailer(?:\/[^'"]*)?['"]/m],
  [
    'dynamic import or require of nodemailer',
    /\b(?:import|require)\s*\(\s*['"]nodemailer(?:\/[^'"]*)?['"]\s*\)/,
  ],
  ['re-export of nodemailer', /^\s*export\s+(?!type\b)[^;]*?\bfrom\s*['"]nodemailer(?:\/[^'"]*)?['"]/m],
  ['nodemailer.createTransport', /\bnodemailer\s*\.\s*createTransport\b/],
  ['another SMTP client', /['"](?:smtp-connection|emailjs|smtp-client|@sendgrid\/mail|mailgun\.js)['"]/],
];

function offences(text: string): string[] {
  return RULES.filter(([, re]) => re.test(text)).map(([name]) => name);
}

describe('one point of control for SMTP', () => {
  it('no file but guard.ts makes a transport or imports nodemailer at run time', () => {
    const found: string[] = [];
    for (const file of files(ROOT)) {
      const rel = relative(ROOT, file).split(sep).join('/');
      if (rel === GUARD || rel === SELF) continue;
      for (const what of offences(readFileSync(file, 'utf8'))) found.push(`${rel}: ${what}`);
    }
    expect(found).toEqual([]);
  });

  it('guard.ts is where the transports are made, and the rules catch the usual forms', () => {
    expect(offences(readFileSync(join(ROOT, GUARD), 'utf8'))).toContain('nodemailer.createTransport');
    expect(offences("import nodemailer from 'nodemailer';")).toContain('runtime import of nodemailer');
    expect(offences("import { createTransport } from 'nodemailer';")).toContain(
      'runtime import of nodemailer',
    );
    expect(offences("import SMTPConnection from 'nodemailer/lib/smtp-connection/index.js';")).toContain(
      'runtime import of nodemailer',
    );
    expect(offences("const m = await import('nodemailer');")).toContain(
      'dynamic import or require of nodemailer',
    );
    expect(offences("import type Mail from 'nodemailer/lib/mailer/index.js';")).toEqual([]);
  });
});
