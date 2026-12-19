// Voice notes on the screen (specs/api/chat-voice.md): the recorder in the composer with a fake microphone and a
// fake MediaRecorder, the bubble with its transcription states, the fold after three lines, the Summarize button
// from 40 words, and the pure helpers. The mock server (mocks/chat.ts) plays the server.
import { ApiError, route } from '@plimail/client';
import type { ChatAttachment, ChatVoice } from '@plimail/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { VoiceNote } from './VoiceNote.tsx';
import {
  canSummarize,
  clock,
  extensionOf,
  micProblem,
  nextSpeed,
  peaksOf,
  pickRecorderMime,
} from './voice.ts';

describe('voice helpers', () => {
  it('writes a length as m:ss', () => {
    expect([0, 999, 1000, 12_400, 65_000, 300_000].map(clock)).toEqual([
      '0:00',
      '0:01',
      '0:01',
      '0:12',
      '1:05',
      '5:00',
    ]);
  });

  it('scales the waveform to the loudest slice and keeps silence low', () => {
    const loud = new Float32Array(640).map((_, i) => (i < 320 ? 0.1 : 0.5));
    const peaks = peaksOf(loud, 64);
    expect(peaks).toHaveLength(64);
    expect(Math.max(...peaks)).toBe(100);
    expect(peaks[0]).toBe(20);
    expect(peaksOf(new Float32Array(640), 64).every((p) => p === 4)).toBe(true);
    expect(peaksOf(new Float32Array(0), 8)).toEqual(Array(8).fill(4));
  });

  it('records WebM Opus where it can and AAC in MP4 on Safari', () => {
    expect(pickRecorderMime({ isTypeSupported: () => true })).toBe('audio/webm;codecs=opus');
    expect(pickRecorderMime({ isTypeSupported: (t) => t.startsWith('audio/mp4') })).toBe(
      'audio/mp4;codecs=mp4a.40.2',
    );
    expect(pickRecorderMime({ isTypeSupported: () => false })).toBeNull();
    expect(extensionOf('audio/mp4')).toBe('m4a');
    expect(extensionOf('audio/webm')).toBe('webm');
  });

  it('cycles the speed 1, 1.5, 2 and the summary starts at 40 words', () => {
    expect([1, 1.5, 2].map((s) => nextSpeed(s as 1))).toEqual([1.5, 2, 1]);
    expect([39, 40].map(canSummarize)).toEqual([false, true]);
  });

  it('tells why the microphone failed', () => {
    const named = (name: string) => Object.assign(new Error(name), { name });
    expect(micProblem(named('NotAllowedError'))).toBe('denied');
    expect(micProblem(named('NotFoundError'))).toBe('missing');
    expect(micProblem(named('NotReadableError'))).toBe('busy');
    expect(micProblem(new Error('x'))).toBe('other');
  });
});

const note = (t: Partial<ChatVoice['transcript']>, durationMs = 12_000): ChatAttachment => ({
  id: '00000000-0000-4000-8000-0000000000a1',
  filename: 'note.webm',
  contentType: 'audio/webm',
  size: 100,
  width: null,
  height: null,
  inline: false,
  url: '/api/chat/conversations/c1/attachments/a1',
  voice: {
    durationMs,
    waveform: [10, 40, 80, 40, 10],
    transcript: { status: 'done', text: null, language: null, words: 0, summary: null, ...t },
  },
});

function bubble(a: ChatAttachment) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <VoiceNote attachment={a} voice={a.voice as ChatVoice} conversationId="c1" author="Claire" />
    </QueryClientProvider>,
  );
}

const words = (n: number) => Array.from({ length: n }, (_, i) => `mot${i}`).join(' ');

describe('the voice note bubble', () => {
  it('says what it is, with its length, and keeps the controls reachable by keyboard', () => {
    bubble(note({ status: 'pending' }));
    const group = screen.getByRole('group', { name: 'Note vocale de Claire, 0:12' });
    expect(within(group).getByRole('button', { name: 'Lire' })).toBeTruthy();
    const slider = within(group).getByRole('slider', { name: 'Position dans la note vocale' });
    expect(slider.getAttribute('tabindex')).toBe('0');
    expect(slider.getAttribute('aria-valuetext')).toBe('0:00 / 0:12');
    expect(within(group).getByRole('button', { name: 'Vitesse de lecture : 1×' }).textContent).toBe('1×');
  });

  it('cycles the speed 1×, 1,5×, 2×', async () => {
    const user = userEvent.setup();
    bubble(note({ status: 'pending' }));
    for (const next of ['1,5×', '2×', '1×']) {
      await user.click(screen.getByRole('button', { name: /Vitesse de lecture/ }));
      expect(screen.getByRole('button', { name: `Vitesse de lecture : ${next}` })).toBeTruthy();
    }
  });

  it('shows « Transcription… » while pending, and the audio is described by it', () => {
    bubble(note({ status: 'pending' }));
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('Transcription…');
    expect(screen.getByRole('group').getAttribute('aria-describedby')).toBe(status.id);
  });

  it.each([
    ['unavailable', 'Pas de transcription'],
    ['failed', 'Transcription indisponible'],
  ] as const)('says %s discreetly and offers nothing else', (status, text) => {
    bubble(note({ status }));
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Résumer' })).toBeNull();
  });

  it('shows a short transcription whole, without a Summarize button', () => {
    bubble(note({ text: words(39), words: 39, language: 'fr' }));
    expect(screen.getByText(words(39))).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Résumer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Afficher tout' })).toBeNull();
  });

  it('says so when nothing was said', () => {
    bubble(note({ text: '', words: 0 }));
    expect(screen.getByText('Aucune parole détectée')).toBeTruthy();
  });

  it('folds a long transcription after three lines, with « Afficher tout » and back', async () => {
    const user = userEvent.setup();
    bubble(note({ text: words(60), words: 60 }));
    const text = screen.getByText(words(60));
    expect(text.className).toMatch(/voiceFolded/);
    expect(text.style.getPropertyValue('--fold-lines')).toBe('3');
    const more = screen.getByRole('button', { name: 'Afficher tout' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await user.click(more);
    expect(text.className).not.toMatch(/voiceFolded/);
    await user.click(screen.getByRole('button', { name: 'Réduire' }));
    expect(text.className).toMatch(/voiceFolded/);
  });

  it('summarizes from 40 words and shows the summary under the text', async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.post(`*${route('chat.summarizeVoice').path}`, () => {
        calls++;
        return HttpResponse.json({
          summary: 'Il demande de signer le bon.',
          transcript: {
            status: 'done',
            text: words(40),
            language: 'fr',
            words: 40,
            summary: 'Il demande de signer le bon.',
          },
        });
      }),
    );
    bubble(note({ text: words(40), words: 40 }));
    await user.click(screen.getByRole('button', { name: 'Résumer' }));
    const summary = await screen.findByRole('region', { name: 'Résumé' });
    expect(summary.textContent).toContain('Il demande de signer le bon.');
    expect(calls).toBe(1);
  });

  it('shows a summary that is already there, with no button', () => {
    bubble(note({ text: words(50), words: 50, summary: 'Déjà résumé.' }));
    expect(screen.getByRole('region', { name: 'Résumé' }).textContent).toContain('Déjà résumé.');
    expect(screen.queryByRole('button', { name: 'Résumer' })).toBeNull();
  });

  it.each([
    ['ai_disabled', 403, 'Activez l’assistant IA dans vos réglages pour résumer.'],
    ['ai_quota', 429, 'Limite de l’assistant atteinte, réessayez plus tard.'],
    ['ai_provider_error', 502, 'Le résumé n’a pas pu être fait.'],
  ])('says what to do when the summary fails with %s', async (code, status, message) => {
    const user = userEvent.setup();
    server.use(
      http.post(`*${route('chat.summarizeVoice').path}`, () =>
        HttpResponse.json({ error: 'x', code }, { status }),
      ),
    );
    bubble(note({ text: words(45), words: 45 }));
    await user.click(screen.getByRole('button', { name: 'Résumer' }));
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.getByRole('button', { name: 'Résumer' })).toBeTruthy();
    expect(new ApiError('x', 403, {}).code).toBeUndefined();
  });

  it('plays the downloaded bytes and follows the playback', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(
        '*/api/chat/conversations/c1/attachments/a1',
        () => new HttpResponse(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/webm' } }),
      ),
    );
    const url = vi.fn(() => 'blob:note');
    Object.assign(URL, { createObjectURL: url, revokeObjectURL: vi.fn() });
    const paused = new WeakMap<HTMLMediaElement, boolean>();
    vi.spyOn(HTMLMediaElement.prototype, 'paused', 'get').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      return paused.get(this) ?? true;
    });
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      paused.set(this, false);
      this.dispatchEvent(new Event('play'));
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
      paused.set(this, true);
      this.dispatchEvent(new Event('pause'));
    });
    const view = bubble(note({ status: 'pending' }));
    await user.click(screen.getByRole('button', { name: 'Lire' }));
    await screen.findByRole('button', { name: 'Pause' });
    expect(play).toHaveBeenCalled();
    expect(url).toHaveBeenCalledTimes(1);
    expect((view.container.querySelector('audio') as HTMLAudioElement).getAttribute('src')).toBe('blob:note');
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    await screen.findByRole('button', { name: 'Lire' });
  });

  it('seeks with the arrow keys on the waveform', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(
        '*/api/chat/conversations/c1/attachments/a1',
        () => new HttpResponse(new Uint8Array([1]), { headers: { 'content-type': 'audio/webm' } }),
      ),
    );
    Object.assign(URL, { createObjectURL: () => 'blob:note', revokeObjectURL: vi.fn() });
    bubble(note({ status: 'pending' }));
    const slider = screen.getByRole('slider');
    slider.focus();
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(slider.getAttribute('aria-valuenow')).toBe('5'));
    await user.keyboard('{End}');
    await waitFor(() => expect(slider.getAttribute('aria-valuenow')).toBe('12'));
  });
});

/** A microphone and a MediaRecorder that record three bytes and can be stopped. */
function fakeRecording(opts: { deny?: string; supported?: boolean } = {}) {
  const stopped = vi.fn();
  class Recorder {
    static isTypeSupported = () => opts.supported !== false;
    state: 'inactive' | 'recording' = 'inactive';
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({
        data: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: 'audio/webm' }),
      });
      this.onstop?.();
    }
  }
  vi.stubGlobal('MediaRecorder', Recorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => {
        if (opts.deny) throw Object.assign(new Error('x'), { name: opts.deny });
        return { getTracks: () => [{ stop: stopped }] };
      }),
    },
  });
  Object.assign(URL, { createObjectURL: () => 'blob:take', revokeObjectURL: vi.fn() });
  return { stopped };
}

async function openGeneral() {
  const user = userEvent.setup();
  await renderApp('/chat');
  await screen.findByRole('heading', { level: 1, name: /support|général/ });
  await user.click(await screen.findByRole('link', { name: /général/ }));
  await screen.findByRole('heading', { level: 1, name: 'général' });
  return user;
}

describe('recording in the composer', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
  });

  it('offers the microphone only where the browser can record', async () => {
    fakeRecording({ supported: false });
    await openGeneral();
    expect(screen.queryByRole('button', { name: 'Enregistrer une note vocale' })).toBeNull();
  });

  it('records, lets the user listen, and sends the note as a message of its own with its transcription pending', async () => {
    const { stopped } = fakeRecording();
    const user = await openGeneral();
    await user.click(await screen.findByRole('button', { name: 'Enregistrer une note vocale' }));
    const stop = await screen.findByRole('button', { name: 'Arrêter l’enregistrement' });
    await waitFor(() => expect((stop as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByRole('timer')).toBeTruthy();
    await user.click(stop);
    // Listen before sending; the microphone is released.
    const group = await screen.findByRole('group', { name: 'Écouter avant d’envoyer' });
    expect(group.querySelector('audio')).toBeTruthy();
    expect(stopped).toHaveBeenCalled();
    await user.click(within(group).getByRole('button', { name: 'Envoyer la note vocale' }));
    const bubbleGroup = await screen.findByRole('group', { name: /^Note vocale de .*, 0:0\d$/ });
    expect(within(bubbleGroup.parentElement as HTMLElement).getByRole('status').textContent).toBe(
      'Transcription…',
    );
    // The recorder is gone and the composer is back.
    expect(screen.queryByRole('button', { name: 'Arrêter l’enregistrement' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Enregistrer une note vocale' })).toBeTruthy();
  });

  it('throws the take away on Cancel: nothing is uploaded and the microphone is released', async () => {
    const { stopped } = fakeRecording();
    let uploads = 0;
    server.use(
      http.post(`*${route('chat.uploadAttachment').path}`, () => {
        uploads++;
        return HttpResponse.json({}, { status: 500 });
      }),
    );
    const user = await openGeneral();
    await user.click(await screen.findByRole('button', { name: 'Enregistrer une note vocale' }));
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Arrêter l’enregistrement' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('group', { name: 'Enregistrement en cours' })).toBeNull();
    expect(stopped).toHaveBeenCalled();
    expect(uploads).toBe(0);
  });

  it('Escape leaves the recorder', async () => {
    fakeRecording();
    const user = await openGeneral();
    await user.click(await screen.findByRole('button', { name: 'Enregistrer une note vocale' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Arrêter l’enregistrement' })),
    );
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('timer')).toBeNull();
  });

  it.each([
    [
      'NotAllowedError',
      'Le micro est bloqué. Autorisez-le pour ce site dans les réglages du navigateur, puis réessayez.',
    ],
    ['NotFoundError', 'Aucun micro n’a été détecté sur cet appareil.'],
    ['NotReadableError', 'Le micro est utilisé par une autre application.'],
  ])('says it clearly when the microphone fails with %s', async (name, message) => {
    fakeRecording({ deny: name });
    const user = await openGeneral();
    await user.click(await screen.findByRole('button', { name: 'Enregistrer une note vocale' }));
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    await user.click(screen.getByRole('button', { name: 'Fermer' }));
    expect(screen.getByRole('button', { name: 'Enregistrer une note vocale' })).toBeTruthy();
  });

  it('keeps the take and says so when the upload fails, so it can be sent again', async () => {
    fakeRecording();
    server.use(
      http.post(`*${route('chat.uploadAttachment').path}`, () =>
        HttpResponse.json({ error: 'x' }, { status: 500 }),
      ),
    );
    const user = await openGeneral();
    await user.click(await screen.findByRole('button', { name: 'Enregistrer une note vocale' }));
    const stop = await screen.findByRole('button', { name: 'Arrêter l’enregistrement' });
    await waitFor(() => expect((stop as HTMLButtonElement).disabled).toBe(false));
    await user.click(stop);
    await user.click(await screen.findByRole('button', { name: 'Envoyer la note vocale' }));
    expect((await screen.findByRole('alert')).textContent).toBe('La note vocale n’a pas pu être envoyée.');
    expect(screen.getByRole('button', { name: 'Envoyer la note vocale' })).toBeTruthy();
  });
});

describe('voice notes in the conversation and the search', () => {
  it('finds a voice note by what was said', async () => {
    fakeRecording();
    const user = await openGeneral();
    await user.click(await screen.findByRole('button', { name: 'Enregistrer une note vocale' }));
    const stop = await screen.findByRole('button', { name: 'Arrêter l’enregistrement' });
    await waitFor(() => expect((stop as HTMLButtonElement).disabled).toBe(false));
    await user.click(stop);
    await user.click(await screen.findByRole('button', { name: 'Envoyer la note vocale' }));
    await screen.findByRole('group', { name: /^Note vocale de/ });
    // The mock transcribes 1.2 s later; the search reads it.
    await waitFor(
      async () => {
        const res = await fetch('/api/chat/search?q=dix%20minutes');
        const found = (await res.json()) as { messages: unknown[] };
        expect(found.messages).toHaveLength(1);
      },
      { timeout: 4000 },
    );
  });
});
