// The dialog that sets the chat photo: choose a picture (JPEG or PNG), see it in the round frame the chat will
// draw, zoom on the middle of it, save. The photo is shown in the chat only, to the members of the user's
// organisation; the account itself has none.
import { Button } from '@plimail/ui';
import { useEffect, useRef, useState } from 'react';
import { Heading } from 'react-aria-components';
import { PhotoFailure, useUploadPhoto } from './api.ts';
import s from './Chat.module.css';
import { ChatModal } from './Dialogs.tsx';
import { cropSquare, PHOTO_ZOOM_MAX, photoProblem } from './photo.ts';
import { tc } from './strings.ts';

export function PhotoDialog({
  name,
  current,
  onClose,
}: {
  name: string;
  current: string | null;
  onClose: () => void;
}) {
  const upload = useUploadPhoto();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!file || typeof URL.createObjectURL !== 'function') return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const choose = (picked: File | undefined) => {
    if (!picked) return;
    const problem = photoProblem(picked);
    setError(problem ? tc.profile.errors[problem] : null);
    if (!problem) {
      setFile(picked);
      setZoom(1);
    }
  };

  const save = async () => {
    if (!file) return;
    setBusy(true);
    try {
      await upload.mutateAsync(await cropSquare(file, zoom));
      onClose();
    } catch (err) {
      setError(tc.profile.errors[err instanceof PhotoFailure ? err.kind : 'other']);
      setBusy(false);
    }
  };

  const shown = preview ?? current;
  return (
    <ChatModal onClose={onClose}>
      <Heading slot="title" className={s.dialogTitle}>
        {tc.profile.photo}
      </Heading>
      <p className={s.dialogText}>{tc.profile.hint}</p>
      <div className={s.photoStage}>
        <div className={s.photoFrame} role="img" aria-label={tc.profile.preview}>
          {shown ? (
            <img
              src={shown}
              alt=""
              className={s.photoImage}
              style={{ transform: `scale(${zoom})` }}
              draggable={false}
            />
          ) : (
            <span className={s.photoInitial} aria-hidden="true">
              {name.slice(0, 1).toUpperCase()}
            </span>
          )}
        </div>
        <div className={s.photoControls}>
          <Button onPress={() => input.current?.click()}>{tc.profile.pick}</Button>
          <input
            ref={input}
            type="file"
            hidden
            accept="image/jpeg,image/png"
            aria-label={tc.profile.pick}
            onChange={(e) => {
              choose(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <label className={s.zoomRow}>
            <span>{tc.profile.zoom}</span>
            <input
              type="range"
              min={1}
              max={PHOTO_ZOOM_MAX}
              step={0.05}
              value={zoom}
              disabled={!file}
              onChange={(e) => setZoom(Number(e.target.value))}
            />
          </label>
          <p className={s.dialogText}>{tc.profile.formats}</p>
        </div>
      </div>
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
      <div className={s.actions}>
        <Button onPress={onClose}>{tc.cancel}</Button>
        <Button variant="primary" isDisabled={!file || busy} onPress={() => void save()}>
          {tc.profile.save}
        </Button>
      </div>
    </ChatModal>
  );
}
