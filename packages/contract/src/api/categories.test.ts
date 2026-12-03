import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CategorySource,
  CategorySourceAdded,
  CategorySourceList,
  CategorySourceToggled,
  categoriesRoutes,
  RefreshCategorySourceResult,
  ToggleCategorySourceBody,
} from './categories.ts';
import { v11EmptyRoutes } from './v1-1-empty.ts';

const specFile = readFileSync(new URL('../../../../specs/api/categories.md', import.meta.url), 'utf8');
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

// A row as the old backend's list query answered it (categories.js l. 72-80).
const listed = {
  id: '6b1f0c2e-3d4a-4e5f-8a9b-0c1d2e3f4a5b',
  source_type: 'url',
  value: 'https://lists.example.org/social.txt',
  label: null,
  enabled: true,
  domain_count: 42,
  last_fetched_at: '2026-11-30T09:12:00.000Z',
  fetch_ok: true,
  fetch_error: null,
  created_at: '2026-11-30T09:11:58.000Z',
};

describe('categories contract', () => {
  it('has unique route ids, none left in v1-1-empty but the AI one', () => {
    const ids = categoriesRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const empty = v11EmptyRoutes.map((r) => r.id as string).filter((id) => id.startsWith('categories.'));
    expect(empty).toEqual(['categories.aiClassify']);
    expect(ids.filter((id) => empty.includes(id))).toEqual([]);
  });

  it('points every route at an existing spec anchor', () => {
    for (const route of categoriesRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/categories.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
  });

  it('accepts the list, with a never fetched source and the built-in set names', () => {
    const manual = { ...listed, source_type: 'manual', value: 'example.org', domain_count: null };
    const body = {
      sources: [{ ...manual, last_fetched_at: null, fetch_ok: null }, listed],
      builtinSets: ['social_networks', 'developer_platforms'],
    };
    expect(CategorySourceList.parse(body)).toBeTruthy();
    expect(CategorySourceList.parse({ sources: [], builtinSets: [] })).toBeTruthy();
    expect(CategorySource.safeParse({ ...listed, domain_count: undefined }).success).toBe(false);
  });

  it('accepts the add and toggle answers, which carry fewer columns', () => {
    const { domain_count: _d, ...added } = listed;
    expect(CategorySourceAdded.parse(added)).toBeTruthy();
    const { created_at: _c, ...toggled } = added;
    expect(CategorySourceToggled.parse({ ...toggled, enabled: false })).toBeTruthy();
    expect(ToggleCategorySourceBody.safeParse({ enabled: 'yes' }).success).toBe(false);
  });

  it('accepts a refresh that failed, still a 200', () => {
    expect(RefreshCategorySourceResult.parse({ ok: true, domainCount: 0, error: 'HTTP 404' })).toBeTruthy();
    expect(RefreshCategorySourceResult.parse({ ok: true, domainCount: 12, error: null })).toBeTruthy();
  });

  it('answers 202 to recategorize', () => {
    const route = categoriesRoutes.find((r) => r.id === 'categories.recategorize');
    expect(route?.responses[202]?.parse({ ok: true })).toEqual({ ok: true });
  });
});
