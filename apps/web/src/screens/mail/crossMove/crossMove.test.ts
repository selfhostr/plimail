import { describe, expect, it } from 'vitest';
import { CHUNK, type ChunkAnswer, sendInChunks, summary } from './crossMove.ts';

const ids = Array.from({ length: 12 }, (_, i) => `m${i + 1}`);

describe('sendInChunks', () => {
  it('sends requests of five, one after the other, and counts each answer', async () => {
    const sent: string[][] = [];
    const progress: number[] = [];
    let running = 0;
    const result = await sendInChunks(
      ids,
      async (chunk) => {
        running++;
        expect(running).toBe(1);
        sent.push(chunk);
        await Promise.resolve();
        running--;
        return { moved: chunk, failed: [] };
      },
      (done, total) => progress.push(done / total),
    );
    expect(CHUNK).toBe(5);
    expect(sent.map((c) => c.length)).toEqual([5, 5, 2]);
    expect(progress).toEqual([5 / 12, 10 / 12, 1]);
    expect(result).toEqual({ moved: ids, failed: [], stopped: [] });
  });

  it('keeps the reasons, and an id the server did not answer for did not move', async () => {
    const result = await sendInChunks(
      ['a', 'b', 'c'],
      async (): Promise<ChunkAnswer> => ({
        moved: ['a', 'zzz'],
        failed: [{ id: 'b', reason: 'source_kept' }],
      }),
      () => {},
    );
    expect(result.moved).toEqual(['a']);
    expect(result.failed).toEqual([
      { id: 'b', reason: 'source_kept' },
      { id: 'c', reason: 'unanswered' },
    ]);
  });

  it('stops at the first request that fails: that one and the rest are not counted as moved', async () => {
    let n = 0;
    const result = await sendInChunks(
      ids,
      async (chunk) => {
        if (++n === 2) throw new Error('offline');
        return { moved: chunk, failed: [] };
      },
      () => {},
    );
    expect(n).toBe(2);
    expect(result.moved).toEqual(ids.slice(0, 5));
    expect(result.stopped).toEqual(ids.slice(5));
  });
});

describe('summary', () => {
  const where = 'Perso › Archives';

  it('says where the mail went', () => {
    expect(summary({ moved: ids, failed: [], stopped: [] }, where)).toEqual({
      text: '12 mails déplacés vers Perso › Archives.',
      tone: 'info',
    });
  });

  it('tells apart mail left in place from mail now in both accounts', () => {
    const s = summary(
      {
        moved: ['a', 'b'],
        failed: [
          { id: 'c', reason: 'source_kept' },
          { id: 'd', reason: 'not_verified' },
          { id: 'e', reason: 'append_failed' },
          { id: 'f', reason: 'changed' },
          { id: 'g', reason: 'no_message_id' },
        ],
        stopped: ['h'],
      },
      where,
    );
    expect(s.tone).toBe('error');
    expect(s.text).toBe(
      [
        '2 mails déplacés vers Perso › Archives.',
        "1 mail est maintenant dans les deux comptes : la copie est arrivée, mais l'original n'a pas pu être retiré.",
        "1 mail est peut-être en double : sa copie n'a pas pu être vérifiée, l'original est resté à sa place.",
        "1 mail sans identifiant (Message-ID) n'a pas été déplacé : rien ne prouverait que c'est bien lui qui serait effacé.",
        "2 mails n'ont pas été déplacés : ils sont restés à leur place.",
        "Le déplacement s'est interrompu : 1 mail n'a pas été traité.",
      ].join(' '),
    );
  });
});
