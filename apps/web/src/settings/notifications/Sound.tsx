// Réglages > Notifications: the sounds (their volume and a preview behind « Régler »), the one of a new mail, then the
// unread badges.
import { useEffect, useRef, useState } from 'react';
import { Badges } from '../../pwa/Badges.tsx';
import { sn } from '../../sounds/copy.ts';
import { playSound, SOUND_CHOICES, soundOf, volumeOf } from '../../sounds/sounds.ts';
import { Select, Toggle } from '../Controls.tsx';
import { Group, Manage, Row, TextButton } from '../kit/Kit.tsx';
import { usePatchPreferences, usePreferencesQuery } from '../prefs.ts';
import { n } from './strings.ts';

export function SoundGroup() {
  const prefs = usePreferencesQuery().data;
  const patch = usePatchPreferences();
  const on = prefs?.soundsEnabled !== false;
  const sound = soundOf(prefs?.notificationSound);
  // A sound chosen in the previous app that is not one of the soft five stays selectable while it is the one in use.
  const choices: readonly string[] =
    sound === 'none' || (SOUND_CHOICES as readonly string[]).includes(sound)
      ? SOUND_CHOICES
      : [...SOUND_CHOICES, sound];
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
  const off = !on || sound === 'none';
  return (
    <Group title={n.soundTitle}>
      <Manage
        label={n.soundsLabel}
        button={n.soundsTune}
        after={
          <Toggle
            aria-label={n.soundsLabel}
            checked={on}
            onChange={(soundsEnabled) => patch.mutate({ soundsEnabled })}
          />
        }
      >
        <Group title={n.soundsLabel} bare>
          <Row label={n.volumeLabel}>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={volume}
              aria-label={n.volumeLabel}
              aria-valuetext={`${volume} %`}
              disabled={off}
              onChange={(e) => setVolume(Number(e.target.value))}
              onPointerUp={() => patch.mutate({ notificationVolume: String(volume) })}
              onKeyUp={() => patch.mutate({ notificationVolume: String(volume) })}
            />
          </Row>
          <Row label={n.previewLabel}>
            <TextButton onPress={preview} isDisabled={off}>
              <span aria-hidden="true">▶</span> {playing ? n.previewing : n.preview}
            </TextButton>
            {(['chat', 'calendar'] as const).map((kind) => (
              <TextButton key={kind} onPress={() => playSound(kind, volume)} isDisabled={!on}>
                <span aria-hidden="true">▶</span> {n.previewKinds[kind]}
              </TextButton>
            ))}
          </Row>
        </Group>
      </Manage>
      <Row label={n.soundLabel}>
        <Select<string>
          aria-label={n.soundLabel}
          value={sound}
          onChange={(notificationSound) => patch.mutate({ notificationSound })}
          options={[
            { value: 'none', label: n.soundNone },
            ...choices.map((id) => ({ value: id, label: sn.labels[id as keyof typeof sn.labels] })),
          ]}
        />
      </Row>
      <Badges />
    </Group>
  );
}
