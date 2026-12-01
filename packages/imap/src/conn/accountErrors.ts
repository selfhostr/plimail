// When an account error is shown and when it is cleared (SPEC.md rule 78).
import {
  type AccountErrorCode,
  type AccountErrorContext,
  classifyAccountError,
  isConnectionRefusal,
} from './errors.ts';

type State = { shown: { code: AccountErrorCode; text: string } | null; streak: number };

export type AccountErrorChange =
  | { kind: 'error'; code: AccountErrorCode; text: string }
  | { kind: 'cleared' }
  | null;

/**
 * Keeps what is currently shown per account so a repeat costs no write and no broadcast. A refusal
 * is shown only from the second consecutive failure: a provider that refuses once then accepts must
 * not paint the account red.
 */
export class AccountErrors {
  private readonly state = new Map<string, State>();
  private readonly minStreak: number;

  constructor(minStreak = 2) {
    this.minStreak = minStreak;
  }

  record(accountId: string, text: string, ctx: AccountErrorContext = {}): AccountErrorChange {
    const s = this.get(accountId);
    s.streak++;
    const classified = classifyAccountError(text, ctx);
    if (classified.code === 'connection' && isConnectionRefusal(text) && s.streak < this.minStreak)
      return null;
    if (s.shown && s.shown.code === classified.code && s.shown.text === classified.text) return null;
    s.shown = classified;
    return { kind: 'error', ...classified };
  }

  /** A success. Reports `cleared` only if an error was being shown. */
  clear(accountId: string): AccountErrorChange {
    const s = this.state.get(accountId);
    if (!s) return null;
    const wasShown = s.shown !== null;
    this.state.delete(accountId);
    return wasShown ? { kind: 'cleared' } : null;
  }

  /** The user edited credentials or signed in again. */
  forget(accountId: string): AccountErrorChange {
    this.state.delete(accountId);
    return { kind: 'cleared' };
  }

  shown(accountId: string): { code: AccountErrorCode; text: string } | null {
    return this.state.get(accountId)?.shown ?? null;
  }

  private get(accountId: string): State {
    let s = this.state.get(accountId);
    if (!s) {
      s = { shown: null, streak: 0 };
      this.state.set(accountId, s);
    }
    return s;
  }
}
