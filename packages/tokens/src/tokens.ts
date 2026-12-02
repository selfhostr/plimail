// Design tokens of the web app, read off the validated mockups in `docs/design/` (dark theme). Where the
// mockups and the selfhostr guidelines (§3.1) disagree, the mockups win; the shared names come from §3.1.
// `tokens.css` is generated from this file (`pnpm --filter @plimail/tokens gen`) and a test keeps them equal.

export const color = {
  /** Page ground. */
  canvas: '#07080a',
  canvasDeep: '#050607',
  /** "À venir" block, cards. */
  surface: '#0b0d10',
  /** Side panels laid over the page (settings panel). */
  surfaceRaised: '#0d0f12',
  /** Search field, attachment chips. */
  surface2: '#111419',
  /** Hairlines, and the background of the active item in a list of links. */
  line: '#16191e',
  /** Secondary button borders, avatar ground. */
  lineStrong: '#23272e',
  /** Selected mail row and its inset border. */
  selected: '#1d2128',
  selectedLine: '#2c3340',
  /** Thread connector arrows. */
  connector: '#4b5563',
  ink: '#eceef1',
  /** Link hover. */
  inkBright: '#ffffff',
  /** Message body text. */
  inkBody: '#d4d7dc',
  /** Subject line in the mail list. */
  inkSoft: '#c9cdd3',
  /** Secondary text, idle icons, counts. */
  ink2: '#8a919c',
  /** Labels, chevrons, placeholders. The contrast floor: nothing that matters. */
  ink3: '#7a818c',
  primary: '#eceef1',
  onPrimary: '#07080a',
  signal: '#2fd17c',
  advisory: '#f2b033',
  warning: '#ff5c5c',
  warningInk: '#ff8a8a',
  info: '#7da9ff',
} as const;

export const font = {
  // `Inter Variable` is the self-hosted face (@fontsource-variable/inter), `Inter` an installed one.
  ui: '"Inter Variable", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif',
  code: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
} as const;

export const fontSize = {
  xs: '11px',
  sm: '12px',
  md: '13px',
  base: '14px',
  lg: '15px',
  xl: '20px',
} as const;

export const fontWeight = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
} as const;

export const radius = {
  chip: '7px',
  item: '8px',
  control: '9px',
  block: '10px',
  card: '12px',
  round: '50%',
} as const;

export const space = {
  '1': '2px',
  '2': '4px',
  '3': '6px',
  '4': '8px',
  '5': '10px',
  '6': '12px',
  '7': '14px',
  '8': '16px',
  '10': '20px',
  '12': '24px',
} as const;

export const size = {
  sidebar: '260px',
  bottomBar: '56px',
  navItem: '32px',
  accountRow: '34px',
  appButton: '34px',
  iconButton: '36px',
  primaryButton: '40px',
  avatar: '28px',
  icon: '18px',
  iconSmall: '14px',
} as const;

export const stroke = {
  icon: '1.6',
  iconSmall: '1.8',
} as const;

export const shadow = {
  lift: '0 1px 0 rgb(255 255 255 / 0.02) inset, 0 1px 2px rgb(0 0 0 / 0.5)',
  float: '0 2px 8px rgb(0 0 0 / 0.5), 0 24px 48px -16px rgb(0 0 0 / 0.8)',
  panel: '-24px 0 48px rgb(0 0 0 / 0.45)',
} as const;

export const motion = {
  ease: 'cubic-bezier(0.16, 1, 0.3, 1)',
  hover: '200ms',
} as const;

export const tokens = {
  color,
  font,
  fontSize,
  fontWeight,
  radius,
  space,
  size,
  stroke,
  shadow,
  motion,
} as const;
export type Tokens = typeof tokens;
export type ColorToken = keyof typeof color;

/** CSS variable prefix of each group. */
const prefix: Record<keyof Tokens, string> = {
  color: 'c',
  font: 'font',
  fontSize: 'fs',
  fontWeight: 'fw',
  radius: 'radius',
  space: 'space',
  size: 'size',
  stroke: 'stroke',
  shadow: 'shadow',
  motion: 'motion',
};

/** `canvasDeep` → `canvas-deep`, `ink2` → `ink-2`, `8` → `8`. */
function kebab(name: string): string {
  return name.replace(/[A-Z]|\d+/g, (m, offset: number) => (offset === 0 ? m : `-${m.toLowerCase()}`));
}

/** The CSS variable name of a token, e.g. `cssVar('color', 'ink2')` → `--c-ink-2`. */
export function cssVar<G extends keyof Tokens>(group: G, name: keyof Tokens[G] & string): string {
  return `--${prefix[group]}-${kebab(name)}`;
}

/** `var(--c-ink-2)` for use in TS styles. */
export function v<G extends keyof Tokens>(group: G, name: keyof Tokens[G] & string): string {
  return `var(${cssVar(group, name)})`;
}

/** Every token as `[variable, value]`, in declaration order. */
export function cssEntries(): [string, string][] {
  const out: [string, string][] = [];
  for (const group of Object.keys(tokens) as (keyof Tokens)[]) {
    for (const [name, value] of Object.entries(tokens[group])) {
      out.push([cssVar(group, name as never), value]);
    }
  }
  return out;
}

/** The content of `tokens.css`. */
export function renderCss(): string {
  const lines = cssEntries().map(([name, value]) => `  ${name}: ${value};`);
  return [
    '/* Generated from tokens.ts by `pnpm --filter @plimail/tokens gen`. Do not edit. */',
    ':root {',
    '  color-scheme: dark;',
    ...lines,
    '}',
    '',
  ].join('\n');
}
