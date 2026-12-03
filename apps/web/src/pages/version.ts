/** The web build's version, set by vite.config.ts; `dev` under tests and the dev server without it. */
export const WEB_VERSION: string = import.meta.env.VITE_WEB_VERSION ?? 'dev';

export const SEEN_KEY = 'plimail.seenVersion';
