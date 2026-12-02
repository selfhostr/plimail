// The "Raccourcis clavier" setting. It is one of the Général settings the contract has no key for, kept in
// this browser by the settings screen under `plimail.settings.local` (settings/prefs.ts). It is read at
// each key press, so the toggle there takes effect without a reload and without a shared store.

export function shortcutsEnabled(): boolean {
  try {
    const raw = localStorage.getItem('plimail.settings.local');
    const stored = raw ? (JSON.parse(raw) as { shortcuts?: unknown }) : null;
    return stored?.shortcuts !== false;
  } catch {
    return true;
  }
}
