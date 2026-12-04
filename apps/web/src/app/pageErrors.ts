// The last errors the page caught itself, kept in memory for the diagnostic report (never sent anywhere).
type PageError = { at: string; message: string };

const MAX = 20;
const errors: PageError[] = [];

export function recordPageError(message: string, now = new Date()) {
  errors.unshift({ at: now.toISOString(), message: message.slice(0, 300) });
  errors.length = Math.min(errors.length, MAX);
}

export const pageErrors = (): readonly PageError[] => errors;

export function resetPageErrors() {
  errors.length = 0;
}

let installed = false;

/** Listens once for uncaught errors and rejected promises. */
export function installPageErrors(target: Window = window) {
  if (installed) return;
  installed = true;
  target.addEventListener('error', (e) => recordPageError(e.message || 'error'));
  target.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    recordPageError(r instanceof Error ? r.message : String(r));
  });
}
