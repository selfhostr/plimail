import type { WsActivity } from '@plimail/contract';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setActiveConversation } from './activeConversation.ts';
import { ACTIVITY_INTERVAL_MS, createActivityReporter } from './activity.ts';

class Bus {
  private handlers = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)?.add(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    this.handlers.get(type)?.delete(fn);
  }
  fire(type: string) {
    for (const fn of this.handlers.get(type) ?? []) fn();
  }
  count(type: string) {
    return this.handlers.get(type)?.size ?? 0;
  }
}

function setup(notify?: { now(): boolean; onChange(l: () => void): () => void }) {
  const doc = Object.assign(new Bus(), {
    visibilityState: 'visible' as DocumentVisibilityState,
    focused: true,
  });
  const win = new Bus();
  const sent: WsActivity[] = [];
  let clock = 1_000_000;
  let accepted = true;
  const reporter = createActivityReporter({
    send: (m) => {
      if (!accepted) return false;
      sent.push(m);
      return true;
    },
    doc: Object.assign(doc, { hasFocus: () => doc.focused }) as never,
    win: win as never,
    now: () => clock,
    ...(notify ? { notify } : {}),
  });
  return {
    doc,
    win,
    sent,
    reporter,
    tick: (ms: number) => {
      clock += ms;
    },
    accept: (v: boolean) => {
      accepted = v;
    },
  };
}

beforeEach(() => setActiveConversation(null));
afterEach(() => setActiveConversation(null));

describe('the activity signal', () => {
  it('is sent on connection and again after each reconnection, with the open conversation', () => {
    const t = setup();
    t.reporter.connected();
    expect(t.sent).toEqual([{ type: 'activity', visible: true, conversationId: null }]);
    setActiveConversation('c1');
    t.reporter.connected();
    expect(t.sent.at(-1)).toEqual({ type: 'activity', visible: true, conversationId: 'c1' });
    expect(t.sent).toHaveLength(3);
  });

  it('follows the visibility and the focus of the page, and does not repeat itself', () => {
    const t = setup();
    t.reporter.connected();
    t.doc.visibilityState = 'hidden';
    t.doc.fire('visibilitychange');
    expect(t.sent.at(-1)).toMatchObject({ visible: false });
    t.win.fire('blur');
    expect(t.sent).toHaveLength(2);
    t.doc.visibilityState = 'visible';
    t.doc.fire('visibilitychange');
    expect(t.sent.at(-1)).toMatchObject({ visible: true });
    expect(t.sent).toHaveLength(3);
    // Shown but another window has the focus: not looked at.
    t.doc.focused = false;
    t.win.fire('blur');
    expect(t.sent.at(-1)).toMatchObject({ visible: false });
    expect(t.sent).toHaveLength(4);
    t.win.fire('blur');
    t.doc.fire('visibilitychange');
    expect(t.sent).toHaveLength(4);
    t.doc.focused = true;
    t.win.fire('focus');
    expect(t.sent.at(-1)).toMatchObject({ visible: true });
    expect(t.sent).toHaveLength(5);
  });

  it('follows the conversation on screen, null once the chat is left', () => {
    const t = setup();
    t.reporter.connected();
    setActiveConversation('c1');
    expect(t.sent.at(-1)).toEqual({ type: 'activity', visible: true, conversationId: 'c1' });
    setActiveConversation('c2');
    expect(t.sent.at(-1)).toMatchObject({ conversationId: 'c2' });
    setActiveConversation(null);
    expect(t.sent.at(-1)).toMatchObject({ conversationId: null });
    expect(t.sent).toHaveLength(4);
  });

  it('is limited to one signal every 30 s while the user interacts, and none for a page nobody touches', () => {
    const t = setup();
    t.reporter.connected();
    t.tick(1000);
    t.win.fire('keydown');
    t.win.fire('pointermove');
    expect(t.sent).toHaveLength(1);
    t.tick(ACTIVITY_INTERVAL_MS);
    t.win.fire('scroll');
    t.win.fire('keydown');
    t.win.fire('pointerdown');
    expect(t.sent).toHaveLength(2);
    t.tick(ACTIVITY_INTERVAL_MS - 1);
    t.win.fire('keydown');
    expect(t.sent).toHaveLength(2);
    t.tick(1);
    t.win.fire('touchstart');
    expect(t.sent).toHaveLength(3);
  });

  it('does not count interactions with a hidden page', () => {
    const t = setup();
    t.reporter.connected();
    t.doc.visibilityState = 'hidden';
    t.doc.fire('visibilitychange');
    t.tick(10 * ACTIVITY_INTERVAL_MS);
    t.win.fire('keydown');
    expect(t.sent).toHaveLength(2);
  });

  it('keeps what no socket could take for the next connection', () => {
    const t = setup();
    t.accept(false);
    setActiveConversation('c1');
    t.doc.fire('visibilitychange');
    expect(t.sent).toEqual([]);
    t.accept(true);
    t.reporter.connected();
    expect(t.sent).toEqual([{ type: 'activity', visible: true, conversationId: 'c1' }]);
  });

  it('lets go of every listener when stopped', () => {
    const t = setup();
    t.reporter.stop();
    expect(t.doc.count('visibilitychange')).toBe(0);
    expect(t.win.count('keydown')).toBe(0);
    expect(t.win.count('scroll')).toBe(0);
    setActiveConversation('c9');
    expect(t.sent).toEqual([]);
  });

  it('says when this page shows the notifications itself, at once when that changes', () => {
    let own = false;
    let tell = () => {};
    const t = setup({
      now: () => own,
      onChange: (l) => {
        tell = l;
        return () => {
          tell = () => {};
        };
      },
    });
    t.reporter.connected();
    expect(t.sent.at(-1)).not.toHaveProperty('notify');
    own = true;
    tell();
    expect(t.sent).toHaveLength(2);
    expect(t.sent.at(-1)).toMatchObject({ notify: true });
    tell();
    expect(t.sent).toHaveLength(2);
    own = false;
    tell();
    expect(t.sent.at(-1)).not.toHaveProperty('notify');
    t.reporter.stop();
  });
});
