// The animated decorations over a page made by hand: what is under the pointer or the focus moves, for whole turns, its
// file downloaded at the first hover only. jsdom draws nothing: the images decode at once here, and what the eye sees is
// in e2e/decorations-animated.spec.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { movingPicture } from '../../../mocks/decorationMoving.ts';
import { followPointer, playOnce, setAnimated, turnOf } from './animate.ts';

const TURN = 400;
/** An animated WebP as far as its chunks go: two images of half a turn. */
function webp(turn = TURN): ArrayBuffer {
  const chunk = (ms: number) => {
    const c = new Uint8Array(8 + 16);
    c.set(new TextEncoder().encode('ANMF'));
    new DataView(c.buffer).setUint32(4, 16, true);
    new DataView(c.buffer).setUint32(20, ms, true);
    return [...c];
  };
  return new Uint8Array([...new Array(12).fill(0), ...chunk(turn / 2), ...chunk(turn / 2)]).buffer;
}

let reduced = false;
let stop: () => void;
let fetched: string[];
let answer: () => Promise<Response>;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const $ = (sel: string) => document.querySelector(sel) as HTMLElement;
const still = (id: string) => $(`#${id} [data-decoration]`) as HTMLImageElement;
const moving = (id: string) => $(`#${id} [data-animated]`) as HTMLImageElement | null;
const over = (sel: string, pointerType = 'mouse') => {
  const e = new Event('pointerover', { bubbles: true });
  Object.defineProperty(e, 'pointerType', { value: pointerType });
  $(sel).dispatchEvent(e);
};
const appears = (id: string) => vi.waitFor(() => expect(moving(id)).toBeTruthy(), { interval: 5 });
const leaves = (id: string) =>
  vi.waitFor(() => expect(moving(id)).toBeNull(), { interval: 5, timeout: 2000 });

beforeEach(() => {
  reduced = false;
  fetched = [];
  answer = async () => new Response(webp());
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
  vi.stubGlobal('fetch', (url: string) => {
    fetched.push(url);
    return answer();
  });
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  HTMLImageElement.prototype.decode = async () => {};
  const img = (id: string) =>
    `<img class="deco" style="--hole: 0.38" data-decoration="${id}" src="/api/chat/decorations/images/${id}-small.webp?v=1">`;
  document.body.innerHTML = `
    <a href="#x" id="row"><span data-decoration-zone id="face">${img('or')}<i id="dot"></i></span><b id="name">Ann</b></a>
    <article><button type="button" id="author">${img('cyber')}</button>
      <div data-decoration-zone id="head"><b id="who">Bob</b></div><p id="text">Hello</p></article>
    <button type="button" id="fixed">${img('argent')}</button>`;
  setAnimated(['or', 'cyber']);
  stop = followPointer();
});
afterEach(() => {
  stop();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('the animated decorations', () => {
  it('reads the length of a turn in the file, and 0 in one that is not animated', () => {
    expect(turnOf(webp())).toBe(TURN);
    expect(turnOf(movingPicture().buffer)).toBe(2200);
    expect(turnOf(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>').buffer)).toBe(0);
    expect(turnOf(new ArrayBuffer(0))).toBe(0);
  });

  it('downloads nothing before a hover; a hover of the row plays, in the place of the still image', async () => {
    await wait(120);
    expect(fetched).toEqual([]);
    over('#name');
    await appears('row');
    expect(fetched).toEqual(['/api/chat/decorations/images/or-anim-small.webp?v=1']);
    const img = moving('row') as HTMLImageElement;
    // Same box, just after the still one: under the presence dot, and nothing else moves.
    expect(img.previousElementSibling).toBe(still('row'));
    expect(img.className).toBe('deco');
    expect(img.style.getPropertyValue('--hole')).toBe('0.38');
    expect(img.getAttribute('aria-hidden')).toBe('true');
    expect(still('row').style.visibility).toBe('hidden');
  });

  it('ends the turn under way when the pointer leaves, then shows the still image', async () => {
    over('#name');
    await appears('row');
    const start = performance.now();
    await wait(TURN * 1.4);
    // Still there: a second turn.
    expect(moving('row')).toBeTruthy();
    over('#text');
    await leaves('row');
    expect(performance.now() - start).toBeGreaterThan(TURN * 2 - 20);
    expect(still('row').style.visibility).toBe('');
  });

  it('plays the next turn to its end too when the page was too busy to stop between the two', async () => {
    over('#name');
    await appears('row');
    const start = performance.now();
    over('#text');
    await wait(TURN / 2);
    while (performance.now() - start < TURN + 200);
    await wait(10);
    expect(moving('row')).toBeTruthy();
    await leaves('row');
    expect(performance.now() - start).toBeGreaterThan(TURN * 2 - 20);
  });

  it('plays each badge for the length its own file says', async () => {
    const lasts = async (id: string, turn: number) => {
      answer = async () => new Response(webp(turn));
      playOnce($(`#${id}`));
      await appears(id);
      const start = performance.now();
      await leaves(id);
      return performance.now() - start;
    };
    expect(await lasts('row', 200)).toBeLessThan(600);
    expect(await lasts('author', 900)).toBeGreaterThan(880);
  });

  it('takes the large file for an avatar of 64 px or more', async () => {
    Object.defineProperty($('#face'), 'clientWidth', { value: 64 });
    over('#face');
    await appears('row');
    expect(fetched).toEqual(['/api/chat/decorations/images/or-anim.webp?v=1']);
  });

  it('moves the photo of a message from its header, not from its text', async () => {
    over('#text');
    await wait(120);
    expect(fetched).toEqual([]);
    over('#who');
    await appears('author');
  });

  it('plays under the keyboard focus', async () => {
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, sel) {
      return sel === ':focus-visible' ? true : matches.call(this, sel);
    });
    $('#row').focus();
    await appears('row');
    $('#row').blur();
    await leaves('row');
    vi.restoreAllMocks();
  });

  it('downloads nothing for a badge only crossed, a touch, a still decoration or a person who wants less motion', async () => {
    over('#name');
    over('#text');
    over('#name', 'touch');
    await wait(120);
    over('#fixed');
    await wait(120);
    reduced = true;
    over('#name');
    playOnce($('#row'));
    await wait(120);
    expect(fetched).toEqual([]);
  });

  it('does not start once the pointer has left before the file came', async () => {
    let come = () => {};
    answer = () => new Promise((r) => (come = () => r(new Response(webp()))));
    over('#name');
    await vi.waitFor(() => expect(fetched).toHaveLength(1));
    over('#text');
    come();
    await wait(50);
    expect(moving('row')).toBeNull();
    expect(still('row').style.visibility).toBe('');
  });

  it('keeps the still image when the file fails, and tries again at the next hover', async () => {
    answer = async () => new Response('', { status: 404 });
    over('#name');
    await vi.waitFor(() => expect(fetched).toHaveLength(1));
    await wait(30);
    expect(moving('row')).toBeNull();
    expect(still('row').style.visibility).toBe('');
    answer = async () => new Response(webp());
    over('#text');
    over('#name');
    await appears('row');
  });

  it('plays one turn, whatever the pointer does, where it is asked to', async () => {
    playOnce($('#row'));
    await appears('row');
    await leaves('row');
    expect(fetched).toHaveLength(1);
    await wait(TURN);
    expect(moving('row')).toBeNull();
  });

  it('gives way at once to another decoration in the same place', async () => {
    over('#name');
    await appears('row');
    still('row').dataset.decoration = 'cosmos';
    still('row').src = '/api/chat/decorations/images/cosmos-small.webp?v=1';
    still('row').dispatchEvent(new Event('load'));
    await vi.waitFor(() => expect(moving('row')).toBeNull(), { timeout: 60, interval: 5 });
    expect(still('row').style.visibility).toBe('');
  });
});
