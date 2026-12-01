import * as contract from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { mergeFixtures, unknownFixtureIds } from '../plan.ts';
import { collectRoutes } from '../routes.ts';
import { fixtureFiles } from './index.ts';

describe('fixture files', () => {
  it('give each route once, and only routes the contract has', () => {
    const fixtures = mergeFixtures(fixtureFiles);
    expect(unknownFixtureIds(collectRoutes(contract as Record<string, unknown>), fixtures)).toEqual([]);
  });
});
