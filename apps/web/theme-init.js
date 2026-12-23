// Sets data-theme on <html> before the first paint. A blocking script served from 'self' (the CSP allows no
// inline script), kept apart from the app bundle so the page never shows the wrong theme while it loads.
// Signed in, the value is the preference cached by src/theme.ts; no cache means the dark default of the mockups.
// Signed out (a sign-in page, or a browser where nobody is known: src/offline/offline.ts), it follows the computer.
try {
  const t = localStorage.getItem('plimail.theme');
  const signedOut =
    /^\/(login|register|forgot|reset)\/*$/.test(location.pathname) ||
    !localStorage.getItem('plimail-offline-user');
  if (signedOut) document.documentElement.dataset.theme = 'system';
  else if (t === 'light' || t === 'system') document.documentElement.dataset.theme = t;
} catch (_e) {
  // storage blocked: nobody is known here
  document.documentElement.dataset.theme = 'system';
}
