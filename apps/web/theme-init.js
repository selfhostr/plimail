// Sets data-theme on <html> before the first paint. A blocking script served from 'self' (the CSP allows no
// inline script), kept apart from the app bundle so the page never shows the wrong theme while it loads.
// The value is the preference cached by src/theme.ts; no cache means the dark default of the mockups.
try {
  const t = localStorage.getItem('plimail.theme');
  if (t === 'light' || t === 'system') document.documentElement.dataset.theme = t;
} catch (_e) {
  // storage blocked: stay dark
}
