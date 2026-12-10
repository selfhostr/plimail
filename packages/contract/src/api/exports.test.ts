import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ExportJob, exportsRoutes, StartExportBody } from './exports.ts';

const specFile = readFileSync(new URL('../../../../specs/api/exports.md', import.meta.url), 'utf8');
const anchors = new Set(
  specFile
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) =>
      l
        .slice(3)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .replace(/ /g, '-'),
    ),
);

describe('exports contract', () => {
  it('points every route at an existing spec anchor', () => {
    for (const route of exportsRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/exports.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
  });

  it('has no mail scope: messages stay on the IMAP server', () => {
    expect(StartExportBody.safeParse({ scopes: ['settings', 'contacts', 'calendar', 'rules'] }).success).toBe(
      true,
    );
    for (const scopes of [['mail'], ['tasks'], []]) {
      expect(StartExportBody.safeParse({ scopes }).success, JSON.stringify(scopes)).toBe(false);
    }
  });

  it('accepts a job in each state', () => {
    for (const status of ['queued', 'running', 'ready', 'failed']) {
      expect(ExportJob.safeParse({ id: 'x', status, progress: 0, size: null, error: null }).success).toBe(
        true,
      );
    }
  });
});
