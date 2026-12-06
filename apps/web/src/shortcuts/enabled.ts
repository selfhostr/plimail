// The "Raccourcis clavier" setting (`shortcutsEnabled` of the user's preferences). Key handlers read it at
// each key press, without a hook, so the preferences query copies the value here (settings/prefs.ts) and the
// toggle in Réglages takes effect at once. Until the preferences load the shortcuts are on, the default.
let enabled = true;

export function setShortcutsEnabled(on: boolean) {
  enabled = on;
}

/** The « Tâches » setting (`tasksEnabled`): off until the preferences say otherwise, as on the server. */
let tasks = false;

export function setTasksEnabled(on: boolean) {
  tasks = on;
}

export function tasksEnabled(): boolean {
  return tasks;
}

export function shortcutsEnabled(): boolean {
  return enabled;
}
