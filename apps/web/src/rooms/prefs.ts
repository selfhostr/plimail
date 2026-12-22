// What a person chose for the rooms, kept in this browser: the microphone, the output, and a volume per person.
const KEY = 'plimail.rooms.prefs';

export type RoomPrefs = {
  micId: string | null;
  outId: string | null;
  /** Local volume per identity, 0 to 1. */
  volumes: Record<string, number>;
};

export function loadPrefs(): RoomPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<RoomPrefs> | null;
    const volumes: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw?.volumes ?? {}))
      if (typeof v === 'number' && v >= 0 && v <= 1) volumes[k] = v;
    return {
      micId: typeof raw?.micId === 'string' ? raw.micId : null,
      outId: typeof raw?.outId === 'string' ? raw.outId : null,
      volumes,
    };
  } catch {
    return { micId: null, outId: null, volumes: {} };
  }
}

export function savePrefs(p: RoomPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Storage full or blocked: the choice lasts until the page closes.
  }
}
