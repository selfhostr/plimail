// A voice note in the thread: play and pause, the waveform as a position slider, the length, the speed, the
// transcription under it (folded after three lines) and, for a long one, a Summarize button. The transcription is
// also the text alternative of the audio (`aria-describedby`). Specs: specs/api/chat-voice.md.
import { ApiError } from '@plimail/client';
import type { ChatAttachment, ChatVoice } from '@plimail/contract';
import { cx } from '@plimail/ui';
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useSummarizeVoice } from './api.ts';
import s from './Chat.module.css';
import { IconPause, IconPlay, IconSparkle } from './icons.tsx';
import { tc } from './strings.ts';
import { canSummarize, clock, nextSpeed, type Speed } from './voice.ts';

const speedLabel = (v: Speed) => `${String(v).replace('.', ',')}×`;

/** Lines the transcription shows before « Afficher tout ». */
const FOLD_LINES = 3;

export function VoiceNote({
  attachment,
  voice,
  conversationId,
  author,
}: {
  attachment: ChatAttachment;
  voice: ChatVoice;
  conversationId: string;
  author: string;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const url = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [speed, setSpeed] = useState<Speed>(1);
  const [failed, setFailed] = useState(false);
  const total = voice.durationMs / 1000;
  const textId = useId();

  useEffect(
    () => () => {
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );

  // The bytes come with the session cookie, then play from memory: the same path on every browser (no Range).
  const load = async (): Promise<HTMLAudioElement | null> => {
    const el = audio.current;
    if (!el) return null;
    if (url.current) return el;
    try {
      const res = await fetch(attachment.url, { credentials: 'include' });
      if (!res.ok) throw new Error(String(res.status));
      const blob = new Blob([await res.arrayBuffer()], { type: attachment.contentType });
      url.current = URL.createObjectURL(blob);
      el.src = url.current;
      setReady(true);
      setFailed(false);
      return el;
    } catch {
      setFailed(true);
      return null;
    }
  };

  const toggle = async () => {
    const el = await load();
    if (!el) return;
    if (el.paused) {
      el.playbackRate = speed;
      await el.play().catch(() => setFailed(true));
    } else el.pause();
  };

  const seek = async (fraction: number) => {
    const el = await load();
    if (!el) return;
    el.currentTime = Math.min(Math.max(fraction, 0), 1) * total;
    setAt(el.currentTime);
  };

  const onKey = (e: KeyboardEvent) => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowUp'
        ? 5
        : e.key === 'ArrowLeft' || e.key === 'ArrowDown'
          ? -5
          : 0;
    if (step) {
      e.preventDefault();
      void seek((at + step) / total);
    } else if (e.key === 'Home') {
      e.preventDefault();
      void seek(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      void seek(1);
    }
  };

  const shown = Math.min(at, total);
  const progress = total > 0 ? shown / total : 0;
  const bars = voice.waveform;

  return (
    <div className={s.voice} data-playing={playing || undefined}>
      {/* biome-ignore lint/a11y/useSemanticElements: a note with its player controls, not a form fieldset */}
      <div
        className={s.voiceBubble}
        role="group"
        aria-label={tc.voice.from(author, clock(voice.durationMs))}
        aria-describedby={textId}
      >
        <button
          type="button"
          className={s.voicePlay}
          aria-label={playing ? tc.voice.pause : tc.voice.play}
          onClick={() => void toggle()}
        >
          {playing ? <IconPause /> : <IconPlay />}
        </button>
        {/* biome-ignore lint/a11y/useSemanticElements: a waveform is the position slider of the note; <input type=range> cannot draw bars */}
        <div
          className={s.voiceWave}
          role="slider"
          tabIndex={0}
          aria-label={tc.voice.position}
          aria-valuemin={0}
          aria-valuemax={Math.round(total)}
          aria-valuenow={Math.round(shown)}
          aria-valuetext={`${clock(shown * 1000)} / ${clock(voice.durationMs)}`}
          onKeyDown={onKey}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            if (box.width > 0) void seek((e.clientX - box.left) / box.width);
          }}
        >
          {bars.map((h, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: the bars never reorder
              key={i}
              className={cx(s.voiceBar, (i + 0.5) / bars.length <= progress && s.voiceBarPlayed)}
              style={{ height: `${Math.max(8, h)}%` }}
            />
          ))}
        </div>
        <span className={s.voiceTime}>{clock(playing || shown > 0 ? shown * 1000 : voice.durationMs)}</span>
        <button
          type="button"
          className={s.voiceSpeed}
          aria-label={tc.voice.speed(speedLabel(speed))}
          onClick={() => {
            const next = nextSpeed(speed);
            setSpeed(next);
            if (audio.current) audio.current.playbackRate = next;
          }}
        >
          {speedLabel(speed)}
        </button>
        {/* biome-ignore lint/a11y/useMediaCaption: the transcription under the bubble is the text alternative */}
        <audio
          ref={audio}
          preload="none"
          hidden
          data-ready={ready || undefined}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setAt(0);
          }}
          onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
        />
      </div>
      {failed && (
        <p className={s.voiceNote} role="alert">
          {tc.voice.loadFailed}
        </p>
      )}
      <Transcript id={textId} voice={voice} attachmentId={attachment.id} conversationId={conversationId} />
    </div>
  );
}

export function Transcript({
  id,
  voice,
  attachmentId,
  conversationId,
}: {
  id: string;
  voice: ChatVoice;
  attachmentId: string;
  conversationId: string;
}) {
  const t = voice.transcript;
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const field = useRef<HTMLParagraphElement>(null);
  const summarize = useSummarizeVoice(conversationId);

  // Folded text that overflows its three lines gets « Afficher tout »; without layout (tests) the length decides.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el || open) return;
    setLong(el.clientHeight > 0 ? el.scrollHeight > el.clientHeight + 1 : (t.text ?? '').length > 300);
  }, [t.text, open]);

  if (t.status === 'pending') {
    return (
      <p id={id} className={cx(s.voiceNote, s.voicePending)} role="status">
        {tc.voice.transcribing}
      </p>
    );
  }
  if (t.status !== 'done') {
    return (
      <p id={id} className={s.voiceNote}>
        {t.status === 'failed' ? tc.voice.failed : tc.voice.none}
      </p>
    );
  }
  const text = t.text ?? '';
  // What was just asked shows at once, before the history catches up with the event.
  const summary = t.summary ?? summarize.data?.summary ?? null;
  const error =
    summarize.error instanceof ApiError
      ? summarize.error.code === 'ai_disabled'
        ? tc.voice.disabled
        : summarize.error.code === 'ai_quota'
          ? tc.voice.quota
          : tc.voice.summaryFailed
      : summarize.error
        ? tc.voice.summaryFailed
        : null;
  return (
    <div className={s.voiceText}>
      {text === '' ? (
        <p id={id} className={s.voiceNote}>
          {tc.voice.silent}
        </p>
      ) : (
        <>
          <p
            id={id}
            ref={field}
            className={cx(s.voiceTranscript, !open && s.voiceFolded)}
            style={{ ['--fold-lines' as string]: FOLD_LINES }}
            lang={t.language ?? undefined}
          >
            {text}
          </p>
          {(long || open) && (
            <button type="button" className={s.voiceLink} aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? tc.voice.showLess : tc.voice.showAll}
            </button>
          )}
        </>
      )}
      {summary ? (
        <section className={s.voiceSummary} aria-label={tc.voice.summary}>
          <h4 className={s.voiceSummaryTitle}>
            <IconSparkle />
            {tc.voice.summary}
          </h4>
          <p className={s.voiceSummaryText}>{summary}</p>
        </section>
      ) : (
        canSummarize(t.words) && (
          <div className={s.voiceActions}>
            <button
              type="button"
              className={s.voiceSummarize}
              disabled={summarize.isPending}
              onClick={() => summarize.mutate(attachmentId)}
            >
              <IconSparkle />
              {summarize.isPending ? tc.voice.summarizing : tc.voice.summarize}
            </button>
            {error && (
              <span className={s.voiceNote} role="alert">
                {error}
              </span>
            )}
          </div>
        )
      )}
    </div>
  );
}
