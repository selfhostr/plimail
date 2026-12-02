import { createContext, useContext } from 'react';
import type { Occurrence } from '../../app/api.ts';

export type Answer = 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';

/** What the screen offers to the events and grids it shows. */
export type Actions = {
  zone: string;
  edit: (o: Occurrence) => void;
  remove: (o: Occurrence) => void;
  reply: (o: Occurrence, answer: Answer) => void;
  move: (o: Occurrence, start: Date, end: Date) => void;
  /** Moves by whole days (`move`) and moves the last edge by whole days (`grow`). */
  moveDays: (o: Occurrence, move: number, grow: number) => void;
  create: (slot: { day: Date; start: number; end: number }) => void;
  /** The occurrence whose answer is being sent, so its buttons wait. */
  replying: string | null;
};

export const ActionsContext = createContext<Actions | null>(null);

export function useActions(): Actions {
  const actions = useContext(ActionsContext);
  if (!actions) throw new Error('The agenda actions are missing');
  return actions;
}
