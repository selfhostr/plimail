// The recorder that takes the place of the composer's field: asks for the microphone, records with MediaRecorder
// (Opus in WebM, AAC in MP4 on Safari) up to five minutes, then lets the user listen before sending or throw it
// away. Sending uploads the note with its length and waveform, then sends it as a message of its own.
import { cx } from '@plimail/ui';
import { useEffect, useRef, useState } from 'react';
import { uploadVoice, useDeleteAttachment, useSend } from './api.ts';
import s from './Chat.module.css';
import { IconSend, IconStop } from './icons.tsx';
import { tc } from './strings.ts';
import { clock, extensionOf, micProblem, pickRecorderMime, VOICE_MAX_MS, waveformOf } from './voice.ts';

type Take = { blob: Blob; mime: string; durationMs: number; url: string };

/** The last seconds before the limit are counted down. */
const COUNTDOWN_MS = 30_000;

export function VoiceRecorder(props: {
  conversationId: string;
  /** The message the note answers. */
  replyTo?: string | undefined;
  onSent: () => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<'starting' | 'recording' | 'review' | 'sending'>('starting');
  const [elapsed, setElapsed] = useState(0);
  const [take, setTake] = useState<Take | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const cancelled = useRef(false);
  const send = useSend(props.conversationId);
  const drop = useDeleteAttachment(props.conversationId);
  const stopButton = useRef<HTMLButtonElement>(null);

  const release = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    for (const t of stream.current?.getTracks() ?? []) t.stop();
    stream.current = null;
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: starts once; the refs hold the rest
  useEffect(() => {
    let live = true;
    (async () => {
      const mime = pickRecorderMime();
      if (!mime || !navigator.mediaDevices?.getUserMedia) {
        setError(tc.voice.unsupported);
        return;
      }
      let media: MediaStream;
      try {
        media = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        if (live) setError(tc.voice[micProblem(err)]);
        return;
      }
      if (!live) {
        for (const t of media.getTracks()) t.stop();
        return;
      }
      stream.current = media;
      const chunks: Blob[] = [];
      const rec = new MediaRecorder(media, { mimeType: mime });
      recorder.current = rec;
      const began = performance.now();
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      rec.onstop = () => {
        const durationMs = Math.min(VOICE_MAX_MS, Math.max(1, Math.round(performance.now() - began)));
        release();
        if (cancelled.current) return;
        const base = (mime.split(';')[0] ?? mime).trim();
        const blob = new Blob(chunks, { type: base });
        setTake({ blob, mime: base, durationMs, url: URL.createObjectURL(blob) });
        setElapsed(durationMs);
        setPhase('review');
      };
      rec.start();
      setPhase('recording');
      timer.current = setInterval(() => {
        const ms = performance.now() - began;
        setElapsed(ms);
        if (ms >= VOICE_MAX_MS && rec.state === 'recording') rec.stop();
      }, 200);
    })();
    return () => {
      live = false;
      cancelled.current = true;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      release();
    };
  }, []);

  // The object URL of a take is freed when it is replaced or the recorder goes.
  useEffect(() => () => void (take && URL.revokeObjectURL(take.url)), [take]);

  useEffect(() => {
    if (phase === 'recording') stopButton.current?.focus();
  }, [phase]);

  const stop = () => {
    if (recorder.current?.state === 'recording') recorder.current.stop();
  };

  const discard = () => {
    cancelled.current = true;
    if (recorder.current?.state === 'recording') recorder.current.stop();
    release();
    props.onClose();
  };

  const submit = async () => {
    if (!take || phase === 'sending') return;
    setPhase('sending');
    setError(null);
    let uploaded: string | null = null;
    try {
      const waveform = await waveformOf(take.blob);
      const file = new File([take.blob], `${tc.voice.note}.${extensionOf(take.mime)}`, { type: take.mime });
      const attachment = await uploadVoice(props.conversationId, file, {
        durationMs: take.durationMs,
        waveform,
      });
      uploaded = attachment.id;
      await send.mutateAsync({ text: '', attachmentIds: [attachment.id], replyTo: props.replyTo });
      props.onSent();
      props.onClose();
    } catch {
      // A note uploaded but not sent would only wait for its 24 hours: take it off now.
      if (uploaded) drop.mutate(uploaded);
      setError(tc.voice.uploadFailed);
      setPhase('review');
    }
  };

  const left = VOICE_MAX_MS - elapsed;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape leaves the recorder from anywhere inside it
    // biome-ignore lint/a11y/useSemanticElements: the recorder's controls, not a form fieldset
    <div
      className={s.recorder}
      role="group"
      aria-label={phase === 'review' || phase === 'sending' ? tc.voice.preview : tc.voice.recording}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          discard();
        }
      }}
    >
      {error && phase !== 'review' ? (
        <>
          <p className={cx(s.recorderText, s.error)} role="alert">
            {error}
          </p>
          <button type="button" className={s.recorderGhost} onClick={props.onClose}>
            {tc.close}
          </button>
        </>
      ) : (
        <>
          {phase === 'recording' || phase === 'starting' ? (
            <>
              <span className={s.recorderDot} aria-hidden="true" />
              <span className={s.recorderClock} role="timer" aria-label={tc.voice.recording}>
                {clock(elapsed)}
              </span>
              {phase === 'recording' && left <= COUNTDOWN_MS && (
                <span className={s.recorderLeft}>{tc.voice.left(clock(left))}</span>
              )}
              <span className={s.recorderSpace} />
              <button type="button" className={s.recorderGhost} onClick={discard}>
                {tc.voice.cancel}
              </button>
              <button
                ref={stopButton}
                type="button"
                className={s.recorderStop}
                aria-label={tc.voice.stop}
                disabled={phase !== 'recording'}
                onClick={stop}
              >
                <IconStop />
              </button>
            </>
          ) : (
            <>
              {take && (
                // biome-ignore lint/a11y/useMediaCaption: the user's own take, not yet sent: no text exists
                <audio className={s.recorderAudio} controls src={take.url} aria-label={tc.voice.preview} />
              )}
              <span className={s.recorderClock}>{clock(take?.durationMs ?? 0)}</span>
              <button
                type="button"
                className={s.recorderGhost}
                disabled={phase === 'sending'}
                onClick={discard}
              >
                {tc.voice.cancel}
              </button>
              <button
                type="button"
                className={s.sendButton}
                aria-label={phase === 'sending' ? tc.voice.sending : tc.voice.send}
                disabled={phase === 'sending'}
                onClick={() => void submit()}
              >
                <IconSend />
              </button>
            </>
          )}
          {error && (
            <p className={cx(s.recorderText, s.error)} role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
