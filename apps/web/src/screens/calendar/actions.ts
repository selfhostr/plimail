import { createContext, useContext } from 'react';
import type { Calendar, Occurrence } from '../../app/api.ts';

export type Answer = 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';

/** What the screen offers to the events and grids it shows. */
export type Actions = {
  zone: string;
  calendarOf: (id: string) => Calendar | undefined;
  edit: (o: Occurrence) => void;
  remove: (o: Occurrence) => void;
  reply: (o: Occurrence, answer: Answer) => void;
  move: (o: Occurrence, start: Date, end: Date) => void;
  /** Moves by whole days (`move`) and moves the last edge by whole days (`grow`). */
  moveDays: (o: Occurrence, move: number, grow: number) => void;
  /** A single copy of the event, in the same calendar. */
  duplicate: (o: Occurrence) => void;
  /** Moves the event to another calendar. */
  changeCalendar: (o: Occurrence, calendarId: string) => void;
  create: (slot: { day: Date; start: number; end: number }) => void;
  /** The occurrence whose details the address asks for, until one of its drawings has claimed them. */
  asked: string | undefined;
  /**
   * Asks, once, for the details of the occurrence `id` to come up: true for the first caller (an all-day event of
   * several days is drawn several times, and only one of them opens).
   */
  claimOpen: (id: string) => boolean;
  /** The occurrence whose answer is being sent, so its buttons wait. */
  replying: string | null;
};

export const ActionsContext = createContext<Actions | null>(null);

export function useActions(): Actions {
  const actions = useContext(ActionsContext);
  if (!actions) throw new Error('The agenda actions are missing');
  return actions;
}
