/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The web build's version, from `apps/web/package.json`, set in `vite.config.ts`. */
  readonly VITE_WEB_VERSION?: string;
}

/** One part of the texts of a language, made by `build/texts.ts`: namespace → tree. */
declare module 'virtual:texts/*' {
  const trees: Record<string, { [key: string]: unknown }>;
  export default trees;
}
