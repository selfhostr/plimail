// Réglages > Notifications: the sound of a new message, its volume and a preview.
import { useEffect, useRef, useState } from 'react';
import { sn } from '../../sounds/copy.ts';
import { playSound, SOUND_IDS, soundOf, volumeOf } from '../../sounds/sounds.ts';
import { Select } from '../Controls.tsx';
import { Group, Row, TextButton } from '../kit/Kit.tsx';
import { usePatchPreferences, usePreferencesQuery } from '../prefs.ts';
import { n } from './strings.ts';

export function SoundGroup() {
  const prefs = usePreferencesQuery().data;
  const patch = usePatchPreferences();
  const sound = soundOf(prefs?.notificationSound);
  const stored = volumeOf(prefs?.notificationVolume);
  // The slider follows the finger; the preference is written when it is let go.
  const [volume, setVolume] = useState(stored);
  useEffect(() => setVolume(stored), [stored]);
  // The preview is a sound and nothing else on screen: the button says it is playing for a moment.
  const [playing, setPlaying] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const preview = () => {
    playSound(sound, volume);
    setPlaying(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPlaying(false), 1500);
  };
  return (
    <Group title={n.soundTitle}>
      <Row label={n.soundLabel}>
        <Select<string>
          aria-label={n.soundLabel}
          value={sound}
          onChange={(notificationSound) => patch.mutate({ notificationSound })}
          options={[
            { value: 'none', label: n.soundNone },
            ...SOUND_IDS.map((id) => ({ value: id as string, label: sn.labels[id] })),
          ]}
        />
      </Row>
      <Row label={n.volumeLabel}>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={volume}
          aria-label={n.volumeLabel}
          aria-valuetext={`${volume} %`}
          disabled={sound === 'none'}
          onChange={(e) => setVolume(Number(e.target.value))}
          onPointerUp={() => patch.mutate({ notificationVolume: String(volume) })}
          onKeyUp={() => patch.mutate({ notificationVolume: String(volume) })}
        />
      </Row>
      <Row label={n.previewLabel}>
        <TextButton onPress={preview} isDisabled={sound === 'none'}>
          {playing ? n.previewing : n.preview}
        </TextButton>
      </Row>
    </Group>
  );
}
