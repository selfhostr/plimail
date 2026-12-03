/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The web build's version, from `apps/web/package.json`, set in `vite.config.ts`. */
  readonly VITE_WEB_VERSION?: string;
}
