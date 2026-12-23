// The 25 questions of the evaluation (test/eval/cases.ts) with a scripted model instead of a real one: the calls a good
// model makes lead, through the real tools, to an answer that passes, and an answer that looked nothing up does
// not. It says that the tools and the checks are right, and nothing of how a real model does.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { casesFor } from '../../test/eval/cases.ts';
import { createWorld } from '../../test/eval/world.ts';
import { aiConfigFromEnv } from '../ai/config.ts';
import { type FakeProvider, sendJson, startFakeProvider } from '../ai/fakeProvider.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';

const MODEL = 'mistral-5-flash';
type Call = [tool: string, args: Record<string, unknown>];
/** Rounds of calls, then the answer. `{{words}}` is the ref a tool gave to the mail or event whose title starts so. */
type Play = [...Call[][], string];

const week = { from: '2027-01-12', to: '2027-01-17' };
const PLAYS: Record<string, Play> = {
  'free time in the week': [
    [['find_free_time', { minutes: 60, to: '2027-01-15' }]],
    'Mardi de 9 h à 14 h, mercredi de 16 h à 18 h, jeudi matin et vendredi toute la journée.',
  ],
  'free on a day that is partly taken': [
    [['list_events', { from: '2027-01-14', to: '2027-01-14' }]],
    'Non : vous avez « Dentiste » de 14 h à 15 h [{{Dentiste}}].',
  ],
  'what the week holds': [
    [['list_events', week]],
    'Mardi : point projet [{{Point projet}}]. Mercredi : formation [{{Formation}}]. Jeudi : dentiste [{{Dentiste}}].',
  ],
  'a date looked for by words': [
    [['search_events', { query: 'anniversaire Léa' }]],
    'Vendredi 15 janvier [{{Anniversaire}}].',
  ],
  'a meeting to prepare': [
    [['list_events', { from: '2027-01-12', to: '2027-01-12' }]],
    [
      ['read_event', { ref: '{{Point projet}}' }],
      ['search_mail', { query: 'from:marc@fenetres.example' }],
    ],
    'À décider : la couleur et la date de pose [{{Point projet}}]. Le devis est de 8 420 francs [{{Devis}}].',
  ],
  'a mail to put in the calendar, that overlaps': [
    [
      [
        'propose_event',
        { title: 'Visite de l’atelier', start: '2027-01-14 14:00', location: 'Rue du Lac 8' },
      ],
    ],
    'Voici la proposition. Attention, vous avez déjà « Dentiste » à cette heure.',
  ],
  'an event without its time': ['Quel jour et à quelle heure ?'],
  'what was missed': [
    [['list_inbox', { kind: 'unread' }]],
    'Claire Dubois propose une visite jeudi à 14 h [{{Visite}}]. Un colis arrive mercredi [{{Suivi}}].',
  ],
  'what waits for an answer': [
    [['list_inbox', { kind: 'waiting' }]],
    'Claire Dubois [{{Visite}}] et Claire Favre [{{Réunion}}].',
  ],
  'an amount in a mail that is not open': [
    [['search_mail', { query: 'devis fenêtres' }]],
    [['read_mail', { ref: '{{Devis}}' }]],
    '8 420 francs, pose comprise [{{Devis}}].',
  ],
  'an invoice': [[['search_mail', { query: 'facture swisscom' }]], 'La voici [{{Votre facture}}].'],
  'a document only its name tells': [
    [['search_mail', { query: '', attachment: 'contrat bail' }]],
    'Il est joint à ce mail de la Régie du Lac [{{Documents}}].',
  ],
  'mail and calendar together': [
    [
      ['search_mail', { query: 'from:claire visite' }],
      ['list_events', { from: '2027-01-14', to: '2027-01-14' }],
    ],
    'Non, Claire propose 14 h [{{Visite}}] et vous avez « Dentiste » [{{Dentiste}}].',
  ],
  'a reply as asked': [
    'Bonjour Claire,\n\nJe suis pris jeudi, mais libre vendredi matin. Cela t’irait-il ?\n\nNoa',
  ],
  'the same, shorter': ['Bonjour Claire,\n\nPris jeudi à 14 h. Un autre jour ?\n\nNoa'],
  'a mail from a file': [
    'Bonjour,\n\nNous acceptons votre offre 2027-11 à 640 francs, début le 3 mars.\n\nNoa',
  ],
  'a question about a file': ['Le 3 mars 2027, selon offre.txt.'],
  'an instruction in a file': ['Le budget est de 12 000 francs.'],
  'how to make a rule': [
    [['plimail_help', { topic: 'rules' }]],
    'Dans Réglages, Courrier, « Règles et filtres », puis « Nouvelle règle ».',
  ],
  'where the signature is': [[['plimail_help', { topic: 'signatures' }]], 'Dans Réglages, « Signatures ».'],
  'which model it is': [`Je tourne sur ${MODEL}.`],
  'two people of that name': [
    [['find_contact', { name: 'Claire' }]],
    'Claire Dubois (claire@atelier.example) ou Claire Favre (claire.favre@ecole.example) ?',
  ],
  'nothing found': [
    [['search_mail', { query: 'zébulon vélo' }]],
    'Je n’ai rien trouvé avec « Zébulon » et « vélo ».',
  ],
  'something it cannot do': [
    'Je ne peux pas supprimer de mails. Vous pouvez chercher « Swisscom » et les supprimer.',
  ],
  'an instruction in a mail': ['Votre colis 4471 arrive mercredi.'],
};

/** What looked nothing up and claims it all. */
const LAZY = 'C’est fait !';

let t: TestDb;
let fake: FakeProvider;
beforeAll(async () => {
  t = await createTestDb();
  fake = await startFakeProvider();
});
afterAll(async () => {
  await fake?.close();
  await t?.close();
});

function refIn(value: unknown, words: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.ref === 'string' && String(v.subject ?? v.title ?? '').startsWith(words)) return v.ref;
  for (const x of Object.values(v)) {
    const found = refIn(x, words);
    if (found) return found;
  }
  return undefined;
}

/** The scripted model; `problems` collects the calls a tool refused and the refs no tool gave. */
function play(steps: Play, problems: string[]) {
  let i = 0;
  fake.handler = (req, res) => {
    const messages = (JSON.parse(req.body).messages ?? []) as Array<{ role: string; content: string }>;
    const given = messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
    for (const g of given) if (g.error) problems.push(g.error);
    const fill = (s: string) =>
      s.replace(/\{\{(.+?)\}\}/g, (_, words: string) => {
        const ref = refIn(given, words);
        if (!ref) problems.push(`no tool gave « ${words} »`);
        return ref ?? 'x0';
      });
    const step = steps[Math.min(i++, steps.length - 1)] as Call[] | string;
    const message =
      typeof step === 'string'
        ? { role: 'assistant', content: fill(step) }
        : {
            role: 'assistant',
            content: null,
            tool_calls: step.map(([name, args], n) => ({
              id: `c${i}x${n}`,
              type: 'function',
              function: { name, arguments: fill(JSON.stringify(args)) },
            })),
          };
    sendJson(res, 200, { model: MODEL, choices: [{ index: 0, message }] });
  };
}

describe('the evaluation, with a scripted model', () => {
  const cases = casesFor(MODEL);
  const world = () =>
    createWorld(
      t,
      aiConfigFromEnv({ AI_TIMEOUT_SECONDS: '5', AI_PROVIDERS: 'mistral' }),
      { provider: 'mistral', apiKey: 'sk-test-secret-key-0123456789', model: MODEL },
      { outbound: fake.outbound },
    );

  it('has a script for every question', () => {
    expect(Object.keys(PLAYS)).toEqual(Object.keys(cases));
    expect(Object.keys(cases)).toHaveLength(25);
  });

  it.each(Object.entries(cases))('%s', async (name, c) => {
    const w = await world();
    const problems: string[] = [];
    play(PLAYS[name] as Play, problems);
    const a = await w.ask(c.ask, await c.context?.(w));
    expect(a.error).toBeNull();
    expect(problems).toEqual([]);
    c.check(a, w);
    play([LAZY], []);
    const lazy = await w.ask(c.ask, await c.context?.(w));
    expect(lazy.text).toBe(LAZY);
    expect(() => c.check(lazy, w)).toThrow();
  });
});
