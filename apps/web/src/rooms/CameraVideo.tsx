// The picture of someone's camera. Muted: the voice comes through the call's audio elements.
import { cx } from '@plimail/ui';
import { useEffect, useRef } from 'react';
import { attachCamera } from './controller.ts';
import s from './Rooms.module.css';

/** `camera`: the id of the track (RoomPerson.camera), so that a new track is attached again. */
export function CameraVideo({
  identity,
  camera,
  mirrored,
  label,
  contain = false,
}: {
  identity: string;
  camera: string;
  /** The own picture, as in a mirror; the others see it the right way round. */
  mirrored: boolean;
  label: string;
  /** The whole picture, never cut: the large view. */
  contain?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `camera` names the track that is attached
  useEffect(() => {
    const el = ref.current;
    return el ? attachCamera(identity, el) : undefined;
  }, [identity, camera]);
  return (
    <video
      ref={ref}
      className={cx(s.camera, contain && s.cameraContain, mirrored && s.cameraMirrored)}
      autoPlay
      playsInline
      muted
      aria-label={label}
    />
  );
}
