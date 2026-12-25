// Sets data-theme on <html> before the first paint, and sends for what the first screen waits for. A blocking script
// served from 'self' (the CSP allows no inline script), kept apart from the app bundle so the page never shows the
// wrong theme while it loads.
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

// The texts of the language chosen here, else of the browser's, come beside the app's code, which else asks for them
// once it runs (src/i18n/core.ts, build/texts.ts). French is in the code itself: it has no file.
try {
  const meta = document.querySelector('meta[name="plimail-texts"]');
  const texts = meta ? JSON.parse(meta.content) : {};
  // A language of its own, or the English one with what is translated of it.
  const names = (code) =>
    texts[`${code}-first`] ? [`${code}-first`] : texts[code] ? ['en-first', code] : [];
  const chosen = localStorage.getItem('plimail.language');
  const own = navigator.language;
  const wanted = chosen ? names(chosen) : names(own).concat(names(own.split('-')[0]));
  for (const file of wanted.flatMap((name) => texts[name] || [])) {
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = file;
    document.head.append(link);
  }
} catch (_e) {
  // the app fetches them itself
}
