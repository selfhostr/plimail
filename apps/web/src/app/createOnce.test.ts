// One thing asked several times: the same key while an answer is missing, a bounded number of tries, and never a second
// try by itself on a server that takes no key.
import { ApiError, NetworkError, route } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import {
  CannotTellError,
  CreateGoneError,
  CreateOnce,
  CreateRemovedError,
  CreateStoppedError,
  createPauses,
  type Earlier,
  NoAnswerError,
} from './createOnce.ts';

const pauses = createPauses.ms;
beforeEach(() => {
  createPauses.ms = [1, 1];
});
afterEach(() => {
  createPauses.ms = pauses;
});

const lost = () => new NetworkError('calendar.createEvent', new Error('reset'));
const answer = (status: number, body: object = {}) =>
  new ApiError('calendar.createEvent', status, { error: 'x', ...body });
const refused = (code: string, id?: string) => answer(409, { code, ...(id ? { id } : {}) });

/** What `auth.me` says at each question, the last one from then on. */
function serverTakesKeys(...says: (boolean | 'silent')[]) {
  const asked = vi.fn();
  server.use(
    http.get(`*${route('auth.me').path}`, () => {
      asked();
      const now = says.length > 1 ? says.shift() : says[0];
      if (now === 'silent') return HttpResponse.error();
      const { createKeys: _, ...old } = fx.me;
      return HttpResponse.json({ user: now ? { ...old, createKeys: true } : old });
    }),
  );
  return asked;
}

type Step = string | Error;

/** A creation whose tries end one after the other as `steps` say: an id, or a failure. */
function creation(...steps: Step[]) {
  const sent: { content: string; key: string | undefined }[] = [];
  const update = vi.fn(async (made: Earlier<string>, _wanted: string): Promise<string> => made.id);
  const remove = vi.fn(async (_made: Earlier<string>): Promise<unknown> => null);
  const once = new CreateOnce<string, string>({
    create: async (content, key) => {
      sent.push({ content, key });
      const step = steps.shift();
      if (step === undefined) throw new Error('one try too many');
      if (step instanceof Error) throw step;
      return step;
    },
    idOf: (made) => made,
    update,
    remove,
  });
  return { once, sent, update, remove, keys: () => new Set(sent.map((s) => s.key)).size };
}

const offline = () => new NetworkError('calendar.createEvent', new Error('offline'), true);

describe('whether it may be there', () => {
  it('is not when the question before the first try has no answer', async () => {
    serverTakesKeys('silent');
    const { once, sent } = creation();
    await expect(once.save('a')).rejects.toBeInstanceOf(NetworkError);
    expect(sent).toHaveLength(0);
    expect(once.mayBeThere).toBe(false);
  });

  it('is not when the browser was offline: the try never left', async () => {
    serverTakesKeys(true);
    const { once, sent } = creation(offline());
    await expect(once.save('a')).rejects.toBeInstanceOf(NetworkError);
    expect(sent).toHaveLength(1);
    expect(once.mayBeThere).toBe(false);
  });

  it('stays so when an earlier try may have arrived, whatever the later ones say', async () => {
    serverTakesKeys(true);
    const { once, sent } = creation(lost(), offline(), offline(), answer(403));
    await expect(once.save('a')).rejects.toBeInstanceOf(NoAnswerError);
    expect(sent).toHaveLength(3);
    expect(once.mayBeThere).toBe(true);
    await expect(once.save('a')).rejects.toBeInstanceOf(ApiError);
    expect(once.mayBeThere).toBe(true);
  });

  it('is so after a lost answer of a server that takes no key', async () => {
    serverTakesKeys(false);
    const { once } = creation(lost());
    await expect(once.save('a')).rejects.toBeInstanceOf(NetworkError);
    expect(once.mayBeThere).toBe(true);
    const refused = creation(answer(400));
    await expect(refused.once.save('a')).rejects.toBeInstanceOf(ApiError);
    expect(refused.once.mayBeThere).toBe(false);
  });
});

describe('a server that takes keys', () => {
  it('sends the same request with the same key after a lost answer, a 5xx and busy', async () => {
    serverTakesKeys(true);
    const { once, sent, keys } = creation(lost(), answer(503), 'e1');
    expect(await once.save('a')).toBe('e1');
    expect(sent).toHaveLength(3);
    expect(keys()).toBe(1);
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);

    const busy = creation(refused('busy'), 'e2');
    expect(await busy.once.save('a')).toBe('e2');
    expect(busy.keys()).toBe(1);
  });

  it('gives up after three tries, and the next save goes with the same key', async () => {
    serverTakesKeys(true);
    const { once, sent, keys } = creation(lost(), lost(), lost(), 'e1');
    await expect(once.save('a')).rejects.toBeInstanceOf(NoAnswerError);
    expect(sent).toHaveLength(3);
    expect(await once.save('a')).toBe('e1');
    expect(keys()).toBe(1);
  });

  it('waits 2 s, then 5 s', () => {
    expect(pauses).toEqual([2_000, 5_000]);
  });

  it('does not repeat what the server refused', async () => {
    serverTakesKeys(true);
    for (const no of [answer(400), answer(409), answer(503, { code: 'caldav_read_only' })]) {
      const { once, sent } = creation(no);
      await expect(once.save('a')).rejects.toBe(no);
      expect(sent).toHaveLength(1);
    }
  });

  it('brings what an earlier try made to what is wanted now', async () => {
    serverTakesKeys(true);
    const { once, sent, update, remove } = creation(lost(), lost(), lost(), refused('create_changed', 'e1'));
    await expect(once.save('a')).rejects.toBeInstanceOf(NoAnswerError);
    expect(await once.save('b')).toBe('e1');
    expect(update.mock.calls).toEqual([[{ id: 'e1', like: 'b', tried: ['a', 'a', 'a'] }, 'b']]);
    expect(sent).toHaveLength(4);
    expect(remove).not.toHaveBeenCalled();
  });

  it('asks the server again when the update finds nothing: the item may have another id', async () => {
    serverTakesKeys(true);
    const changed = (id: string) => refused('create_changed', id);
    const { once, update, keys } = creation(lost(), changed('old'), changed('new'));
    update.mockRejectedValueOnce(answer(404));
    expect(await once.save('a')).toBe('new');
    expect(keys()).toBe(1);
  });

  it('updates again after a lost answer to the update', async () => {
    serverTakesKeys(true);
    const { once, sent, update } = creation(lost(), refused('create_changed', 'e1'));
    update.mockRejectedValueOnce(lost());
    expect(await once.save('a')).toBe('e1');
    expect(update).toHaveBeenCalledTimes(2);
    expect(sent).toHaveLength(2);
  });

  it('goes on by updates when the form comes back to what was created first', async () => {
    serverTakesKeys(true);
    // The server would say « created » to a third « a », while the item may hold « b ».
    const { once, sent, update } = creation(lost(), lost(), lost(), refused('create_changed', 'e1'), 'e1');
    await expect(once.save('a')).rejects.toBeInstanceOf(NoAnswerError);
    for (let i = 0; i < 3; i++) update.mockRejectedValueOnce(lost());
    await expect(once.save('b')).rejects.toBeInstanceOf(NoAnswerError);
    expect(once.mayBeThere).toBe(true);
    expect(await once.save('a')).toBe('e1');
    expect(sent).toHaveLength(4);
    // The updates without an answer count among what the item may hold: guests, a colour to take off.
    expect(update).toHaveBeenLastCalledWith(
      { id: 'e1', like: 'b', tried: ['a', 'a', 'a', 'b', 'b', 'b'] },
      'a',
    );
  });

  it('takes nothing but the id from the creation asked again after a 404', async () => {
    serverTakesKeys(true);
    const { once, sent, update } = creation(lost(), refused('create_changed', 'old'), 'new');
    update.mockRejectedValueOnce(lost()).mockRejectedValueOnce(answer(404));
    createPauses.ms = [1, 1, 1];
    expect(await once.save('a')).toBe('new');
    expect(sent).toHaveLength(3);
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'new' }), 'a');
  });

  it('says that it was deleted when the update finds nothing and the server knows no other id', async () => {
    serverTakesKeys(true);
    const gone = refused('create_gone');
    const { once, sent, update } = creation(lost(), refused('create_changed', 'e1'), gone, 'e2');
    update.mockRejectedValueOnce(answer(404));
    await expect(once.save('a')).rejects.toBeInstanceOf(CreateGoneError);
    expect(once.mayBeThere).toBe(false);
    expect(await once.save('a')).toBe('e2');
    expect(sent.at(-1)?.key).not.toBe(sent[0]?.key);
  });

  it('asks nothing by the key of a server replaced by an older one', async () => {
    serverTakesKeys(true, true, false);
    const { once, sent, update } = creation(lost(), refused('create_changed', 'e1'));
    update.mockRejectedValueOnce(answer(404));
    await expect(once.save('a')).rejects.toBeInstanceOf(CannotTellError);
    expect(sent).toHaveLength(2);
    expect(once.mayBeThere).toBe(true);
  });

  it('deletes what cannot be moved, and makes it anew with a new key', async () => {
    serverTakesKeys(true);
    const { once, sent, update, remove } = creation(lost(), refused('create_changed', 'e1'), 'e2');
    update.mockResolvedValue('elsewhere');
    expect(await once.save('a')).toBe('e2');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(sent[1]?.key).toBe(sent[0]?.key);
    expect(sent[2]?.key).not.toBe(sent[0]?.key);
  });

  it('makes it anew without a word when the answer of that delete was lost', async () => {
    serverTakesKeys(true);
    const changed = refused('create_changed', 'e1');
    const { once, update, remove } = creation(lost(), changed, refused('create_gone'), 'e2');
    update.mockResolvedValueOnce('elsewhere').mockRejectedValueOnce(answer(404));
    remove.mockRejectedValueOnce(lost());
    expect(await once.save('a')).toBe('e2');
  });

  it('finds by the earlier request a thing of another kind', async () => {
    serverTakesKeys(true);
    const { once, sent, update } = creation(lost(), lost(), lost(), refused('create_changed'), 'c1');
    await expect(once.save('a')).rejects.toBeInstanceOf(NoAnswerError);
    expect(await once.save('b')).toBe('c1');
    expect(sent.at(-1)?.content).toBe('a');
    expect(update.mock.calls[0]?.[0]).toMatchObject({ id: 'c1', like: 'a' });
  });

  it('says that it was deleted, and saving again makes a new one', async () => {
    serverTakesKeys(true);
    const { once, sent } = creation(lost(), refused('create_gone'), 'e2');
    await expect(once.save('a')).rejects.toBeInstanceOf(CreateGoneError);
    expect(await once.save('a')).toBe('e2');
    expect(sent[2]?.key).not.toBe(sent[0]?.key);
  });

  it('sends nothing more once its form is closed', async () => {
    serverTakesKeys(true);
    const { once, sent } = creation(lost(), 'e1');
    createPauses.ms = [500];
    const saving = once.save('a');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    once.stop();
    await expect(saving).rejects.toBeInstanceOf(CreateStoppedError);
    expect(sent).toHaveLength(1);
  });
});

describe('what was deleted to be made anew elsewhere', () => {
  /** « a » was made as e1 on a first try, and cannot be moved to where « b » wants it. The next creations end as `steps`. */
  const elsewhere = async (...steps: Step[]) => {
    serverTakesKeys(true);
    const all = creation(lost(), lost(), lost(), refused('create_changed', 'e1'), ...steps);
    await expect(all.once.save('a')).rejects.toBeInstanceOf(NoAnswerError);
    all.update.mockResolvedValueOnce('elsewhere');
    return all;
  };
  const removed = (unsure: boolean) => ({ name: 'CreateRemovedError', unsure });

  it('is created again by itself when the network cuts after the delete, with one key', async () => {
    const { once, sent, remove } = await elsewhere(offline(), offline(), 'e2');
    expect(await once.save('b')).toBe('e2');
    expect(remove).toHaveBeenCalledTimes(1);
    expect(new Set(sent.slice(4).map((s) => s.key)).size).toBe(1);
    expect(sent.at(-1)?.key).not.toBe(sent[0]?.key);
  });

  it('is said to be nowhere when it cannot be, and the next save creates it', async () => {
    const { once, update, remove, sent } = await elsewhere(offline(), offline(), offline(), 'e2');
    await expect(once.save('b')).rejects.toMatchObject(removed(false));
    expect(sent).toHaveLength(7);
    expect(await once.save('b')).toBe('e2');
    expect(update).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(sent.at(-1)?.key).toBe(sent[4]?.key);
  });

  it('is said so too when the new place refuses it, with the reason, until it is created', async () => {
    const no = answer(400, { code: 'color_unavailable' });
    const { once, sent } = await elsewhere(no, no, 'e2');
    await expect(once.save('b')).rejects.toMatchObject({ ...removed(false), cause: no });
    expect(sent).toHaveLength(5);
    expect(once.mayBeThere).toBe(false);
    await expect(once.save('b')).rejects.toBeInstanceOf(CreateRemovedError);
    expect(await once.save('c')).toBe('e2');
  });

  it('may be in the new place when the creation there had no answer', async () => {
    const { once, sent } = await elsewhere(lost(), lost(), lost(), 'e2');
    await expect(once.save('b')).rejects.toMatchObject(removed(true));
    expect(once.mayBeThere).toBe(true);
    expect(await once.save('b')).toBe('e2');
    expect(new Set(sent.slice(4).map((s) => s.key)).size).toBe(1);
  });

  it('is created again where it was first when the person goes back there', async () => {
    const { once, update } = await elsewhere(offline(), offline(), offline(), 'e2');
    await expect(once.save('b')).rejects.toMatchObject(removed(false));
    expect(await once.save('a')).toBe('e2');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('is not known to be deleted when the delete had no answer', async () => {
    const gone = refused('create_gone');
    const { once, update, remove } = await elsewhere(gone, 'e2');
    update.mockResolvedValueOnce('elsewhere').mockResolvedValueOnce('elsewhere');
    for (let i = 0; i < 3; i++) remove.mockRejectedValueOnce(lost());
    await expect(once.save('b')).rejects.toBeInstanceOf(NoAnswerError);
    expect(once.mayBeThere).toBe(true);
    // Back to the first place, where our own delete did arrive: made anew, without a word.
    update.mockRejectedValueOnce(answer(404));
    expect(await once.save('a')).toBe('e2');
  });

  it('is not taken for deleted by us when the delete was refused, then somebody else deleted it', async () => {
    const { once, update, remove } = await elsewhere(refused('create_gone'));
    remove.mockRejectedValueOnce(answer(403));
    await expect(once.save('b')).rejects.toMatchObject({ status: 403 });
    update.mockRejectedValueOnce(answer(404));
    await expect(once.save('a')).rejects.toBeInstanceOf(CreateGoneError);
  });
});

describe('a server that may not take keys', () => {
  it('sends no key to an older one, and never repeats by itself', async () => {
    serverTakesKeys(false);
    const failure = lost();
    const { once, sent } = creation(failure);
    await expect(once.save('a')).rejects.toBe(failure);
    expect(sent).toEqual([{ content: 'a', key: undefined }]);
  });

  it('stops when the server was replaced by an older one between two tries', async () => {
    serverTakesKeys(true, false);
    const { once, sent } = creation(lost(), 'e2');
    await expect(once.save('a')).rejects.toBeInstanceOf(CannotTellError);
    expect(sent).toHaveLength(1);
    expect(once.mayBeThere).toBe(true);
    // Asked again, the person has decided.
    expect(await once.save('a')).toBe('e2');
    expect(sent.at(-1)?.key).toBeUndefined();
  });

  it('sends nothing while it cannot ask', async () => {
    serverTakesKeys('silent');
    const never = creation();
    await expect(never.once.save('a')).rejects.toBeInstanceOf(NetworkError);
    expect(never.sent).toHaveLength(0);

    const asked = serverTakesKeys(true, 'silent', 'silent', true);
    const { once, sent } = creation(lost(), 'e1');
    await expect(once.save('a')).rejects.toBeInstanceOf(NoAnswerError);
    expect(sent).toHaveLength(1);
    expect(asked).toHaveBeenCalledTimes(3);
    expect(await once.save('a')).toBe('e1');
  });
});
