import type { MessageRow } from './rows.ts';

export type InsertedRow = { id: string; row: MessageRow };

/**
 * The rows a sync inserted. An incremental sync needs every one of them afterwards (rules, announcement).
 * A first fill needs only its count and its newest few (the news of a new account's INBOX), so it keeps the
 * `newest` highest UIDs: the scale soak saw a 50 000-message fill hold every parsed row until it ended.
 */
export class InsertedRows {
  private readonly keepAll: boolean;
  private readonly newest: number;
  private kept: InsertedRow[] = [];
  count = 0;

  constructor(opts: { keepAll: boolean; newest: number }) {
    this.keepAll = opts.keepAll;
    this.newest = opts.newest;
  }

  add(entry: InsertedRow): void {
    this.count++;
    this.kept.push(entry);
    if (!this.keepAll && this.kept.length > this.newest) {
      this.kept.sort((a, b) => b.row.uid - a.row.uid);
      this.kept.length = this.newest;
    }
  }

  /** Every inserted row, or for a first fill the newest ones. */
  get rows(): readonly InsertedRow[] {
    return this.kept;
  }
}
