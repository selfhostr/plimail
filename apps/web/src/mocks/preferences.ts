// What the API does with a `PATCH /api/auth/preferences` (specs/api/auth.md#authpatchpreferences), for the
// keys the web app writes: the theme is one of the server's three names, and the pairs stay in step.
const THEMES = ['system', 'selfhostr', 'selfhostr-light'];

export function applyPreferencesPatch(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...current, ...patch };
  if ('theme' in patch && !THEMES.includes(String(patch.theme))) next.theme = 'system';
  if ('remoteImages' in patch) next.blockRemoteImages = patch.remoteImages !== 'always';
  if ('undoSendDelay' in patch) next.undoSend = patch.undoSendDelay !== 0;
  return next;
}
