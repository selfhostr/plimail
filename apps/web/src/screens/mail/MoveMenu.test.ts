import { describe, expect, it } from 'vitest';
import { moveAccounts } from './MoveMenu.tsx';

const account = (id: string, sort_order: number | null, enabled: boolean | null = true) => ({
  id,
  name: id,
  sort_order,
  enabled,
});

describe('moveAccounts', () => {
  it("lists the messages' own account first, then the left column's order, without disabled accounts", () => {
    const list = [account('Perso', 0), account('Gmail', 2), account('Off', 1, false), account('Asso', 3)];
    expect(moveAccounts(list, 'Gmail').map((a) => a.id)).toEqual(['Gmail', 'Perso', 'Asso']);
    expect(moveAccounts(list, 'Perso').map((a) => a.id)).toEqual(['Perso', 'Gmail', 'Asso']);
  });
});
