// The quick-add field takes a title with an optional day and time at its end: « Rappeler Marc demain 10h ».
// Only these forms are understood (no other date words), so that a title is never cut by a guess.
import { dueInput } from './model.ts';

const DAY_WORDS = [
  { re: /\s+(?:aujourd['’]hui)$/i, add: 0 },
  { re: /\s+(?:après-demain|apres-demain)$/i, add: 2 },
  { re: /\s+demain$/i, add: 1 },
] as const;
const TIME = /\s+(?:à\s+)?(\d{1,2})(?:h|:)(\d{2})?$/i;

export type QuickAdd = { summary: string; due: ReturnType<typeof dueInput> | null };

export function parseQuickAdd(input: string, now: Date): QuickAdd {
  let text = input.trim();
  let time: { h: number; m: number } | null = null;
  const tm = TIME.exec(text);
  if (tm) {
    const h = Number(tm[1]);
    const m = tm[2] ? Number(tm[2]) : 0;
    if (h < 24 && m < 60) {
      time = { h, m };
      text = text.slice(0, tm.index);
    }
  }
  let add: number | null = null;
  for (const w of DAY_WORDS) {
    const m = w.re.exec(text);
    if (m) {
      add = w.add;
      text = text.slice(0, m.index);
      break;
    }
  }
  // A time with no day means today; neither means no date. A title that is only a date stays a title.
  if (!text.trim() || (add === null && time === null)) return { summary: input.trim(), due: null };
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (add ?? 0));
  if (time) day.setHours(time.h, time.m, 0, 0);
  return { summary: text.trim(), due: dueInput(day, time !== null) };
}
