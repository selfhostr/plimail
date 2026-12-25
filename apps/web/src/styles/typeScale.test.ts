// One type scale and one spacing grid for the whole app. A font size typed in pixels, a token that does not
// exist, or a padding of 10 or 14 px is how the screens drifted into a dozen sizes and uneven gaps: every
// stylesheet of apps/web and packages/ui takes its sizes from packages/tokens.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fontSize, size, space } from '@plimail/tokens';
import { describe, expect, it } from 'vitest';

const src = join(import.meta.dirname, '..');
const ui = join(src, '..', '..', '..', 'packages', 'ui', 'src');

/** Font sizes drawn to the size of a glyph rather than read as text: avatar initials, emoji, file-type plates. */
const GLYPHS: Record<string, string[]> = {
  // The signed-out pages: the wordmark beside the logo, the line at the foot of the sheet, the titles.
  'screens/auth/Auth.module.css': ['28px', '26px', '26px', '32px'],
  'screens/auth/LockScreen.module.css': ['28px'],
  'screens/contacts/Detail.module.css': ['24px'],
  // The title of a page of the settings, a step above that of a mail, and it follows Taille du texte.
  'settings/SettingsPage.module.css': ['calc(var(--fs-xl) + 4px)'],
  // The code to type at Microsoft, read from across a desk.
  'settings/accounts/Accounts.module.css': ['28px'],
  'screens/mail/ReadingPane.module.css': ['16px'],
  'reactions/Reactions.module.css': ['22px'],
  // An emoji alone in a message is a picture of an emoji, not text: 48 px up to three, 32 px up to ten.
  'emoji/BigEmoji.module.css': ['48px', '32px'],
  // The copies of an emoji that fly off a reaction are a fraction of the chip's own size.
  'reactions/burst.module.css': ['0.7em'],
  // The initial in the 16 px photo beside what a message answers.
  'screens/chat/reply/Reply.module.css': ['9px'],
  // The initials on the tiles of a voice room, sized to the avatar (88, 64 and 36 px).
  'rooms/Rooms.module.css': ['36px', '26px', '15px'],
  // The initial in the avatar of the rail, then the unread count in a badge: sized to their box, not read as text.
  'shell/Rail.module.css': ['16px', '10px'],
  // The heading of an open post, a notch above the largest text size.
  'screens/chat/Chat.module.css': ['10px', '22px'],
  // The initials in the enlarged photo of a person, sized to the photo (300 px).
  'screens/chat/decorations/Decorations.module.css': ['6rem', '6rem'],
  // The period of the agenda and the title of the event open in its list, to the validated mockup.
  'screens/calendar/DateJump.module.css': ['3px'],
  'screens/calendar/ListView.module.css': ['calc(var(--fs-xl) + 4px)'],
  // The title of the event being written, a step above the largest text and following Taille du texte.
  'screens/calendar/EventForm.module.css': ['4px'],
  // The initials in the photo of the profile (96 px) and of its menu (44 px).
  'screens/chat/ProfileDialog.module.css': ['40px'],
  'screens/chat/ProfileMenuPanel.module.css': ['18px'],
  'screens/compose/Compose.module.css': ['9px'],
  // Collapsed sidebar: the label of a button is hidden by a zero size.
  'shell/Shell.module.css': ['0'],
  // A previewed document's text follows the viewer's zoom (--z) and its own headings' relative sizes.
  'screens/mail/preview/Viewer.module.css': [
    'calc(var(--fs-md) * var(--z, 1))',
    'calc(var(--fs-lg) * var(--z, 1))',
    '1.5em',
  ],
  // The printed sheet of a mail, measured in points like paper.
  'screens/mail/actions/Extra.module.css': ['16pt', '10pt'],
};

/**
 * Paddings and gaps kept off the grid: the optical nudges of the calendar's dense cards, chips and rows, and the
 * rail of the navigation, validated on screen (a pixel more or less shows).
 */
const OFF_GRID: Record<string, string[]> = {
  // The fields and buttons of the sign-in page, to the pixel of the validated mockup.
  'screens/auth/Auth.module.css': ['gap: 10px', 'margin-top: 10px', 'gap: 10px'],
  // The rail, its tooltip and the profile menu opened from it, to the pixel of the validated navigation mockup.
  'shell/Rail.module.css': ['gap: 6px', 'padding: 14px 0', 'padding: 5px 9px'],
  'pages/ProfileMenu.module.css': ['padding: 6px', 'padding: 8px 10px 6px'],
  'pages/ThemeSwitch.module.css': ['padding: 3px'],
  // The call panel and the head of a room, to the pixel of the validated mockup.
  'rooms/Rooms.module.css': ['gap: 10px', 'gap: 6px'],
  // The left column of the Messagerie and its menus, to the pixel of the validated mockup.
  'screens/chat/ChatNav.module.css': [
    'padding: 0 10px',
    'gap: 10px',
    'padding: 0 5px',
    'padding: 1px 6px',
    'padding: 0 var(--space-6) 0 42px',
  ],
  'screens/chat/Menus.module.css': [
    'padding: 6px',
    'gap: 10px',
    'padding: var(--space-4) 10px',
    'padding: 6px 10px var(--space-6)',
  ],
  'screens/chat/ProfileMenuPanel.module.css': ['padding: 6px'],
  'screens/calendar/DayBars.module.css': ['gap: 5px'],
  // The segmented views and the cards of the week, to the pixel of the validated mockup.
  'screens/calendar/Calendar.module.css': ['padding: 3px'],
  'screens/calendar/TimeGrid.module.css': ['padding: 7px var(--space-4)'],
};

function stylesheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? stylesheets(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : [],
  );
}

const files = [...stylesheets(src), ...stylesheets(ui)]
  // Paper is measured in points.
  .filter((f) => !f.endsWith('print.css'))
  .map((f) => ({ rel: relative(f.startsWith(ui) ? join(ui, '..', '..') : src, f), css: strip(f) }));

function strip(file: string) {
  return readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

/** The size in each `font-size` and `font` declaration that is not a `var(--fs-*)`. */
function literalFontSizes(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/(?<![\w-])font-size\s*:\s*([^;}]+)/g)) {
    const v = (m[1] ?? '').trim();
    if (!/^var\(--fs-[a-z]+\)$/.test(v) && v !== 'inherit' && !v.startsWith('var(--')) out.push(v);
  }
  for (const m of css.matchAll(/(?<![\w-])font\s*:\s*([^;}]+)/g)) {
    const px = (m[1] ?? '').match(/(?<![\w.-])\d+(?:\.\d+)?px\b/);
    if (px) out.push(px[0]);
  }
  return out;
}

/** Padding, margin and gap lengths off the 4 px grid (0, 1 and 2 px nudges are fine). */
function offGrid(css: string): string[] {
  const out: string[] = [];
  const decl = /(?<![\w-])((?:padding|margin)(?:-[a-z-]+)?|gap|row-gap|column-gap)\s*:\s*([^;}]+)/g;
  for (const m of css.matchAll(decl)) {
    const v = m[2] ?? '';
    for (const px of v.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?)px/g)) {
      const n = Number(px[1]);
      if (n > 2 && n % 4 !== 0) out.push(`${m[1]}: ${v.trim()}`);
    }
    for (const t of v.matchAll(/--space-(\d+)/g)) {
      const px = Number.parseInt(space[t[1] as keyof typeof space] ?? 'NaN', 10);
      if (px > 2 && px % 4 !== 0) out.push(`${m[1]}: ${v.trim()}`);
    }
  }
  return out;
}

describe('the type scale', () => {
  it('has five sizes, one step apart, then two named ones for the chat (messages 15, people 16)', () => {
    expect(Object.entries(fontSize)).toEqual([
      ['xs', '11px'],
      ['sm', '12px'],
      ['md', '13px'],
      ['lg', '14px'],
      ['xl', '18px'],
      ['message', '15px'],
      ['person', '16px'],
    ]);
  });

  it('finds a pixel size in font-size and in the font shorthand, not a token', () => {
    expect(
      literalFontSizes('a{font-size:24px}b{font:600 12px var(--font-ui)}c{font-size:var(--fs-md)}'),
    ).toEqual(['24px', '12px']);
  });

  it('is the only source of font sizes in the stylesheets', () => {
    const found = files.flatMap(({ rel, css }) => {
      const allowed = [...(GLYPHS[rel] ?? [])];
      return literalFontSizes(css)
        .filter((v) => {
          const i = allowed.indexOf(v);
          if (i < 0) return true;
          allowed.splice(i, 1);
          return false;
        })
        .map((v) => `${rel}: ${v}`);
    });
    expect(found).toEqual([]);
  });
});

describe('the spacing grid', () => {
  it('flags 10 and 14 px and the old 6 px token, not 8, 2 or a calc of the grid', () => {
    expect(offGrid('a{padding:10px 14px;gap:8px;margin:2px}')).toEqual([
      'padding: 10px 14px',
      'padding: 10px 14px',
    ]);
    expect(offGrid('a{gap:var(--space-4);margin:calc(-1 * var(--space-2))}')).toEqual([]);
  });

  it('keeps every padding, margin and gap on 4 px', () => {
    const found = files.flatMap(({ rel, css }) => {
      const allowed = OFF_GRID[rel] ?? [];
      return offGrid(css)
        .filter((d) => !allowed.includes(d))
        .map((d) => `${rel}: ${d}`);
    });
    expect(found).toEqual([]);
  });

  it('only names tokens that exist', () => {
    const known = new Set([
      ...Object.keys(fontSize).map((k) => `--fs-${k}`),
      ...Object.keys(space).map((k) => `--space-${k}`),
      ...Object.keys(size).map((k) => `--size-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`),
    ]);
    const found = files.flatMap(({ rel, css }) =>
      [...css.matchAll(/var\((--(?:fs|space|size)-[\w-]+)/g)]
        .map((m) => m[1] ?? '')
        .filter((name) => !known.has(name))
        .map((name) => `${rel}: ${name}`),
    );
    expect(found).toEqual([]);
  });
});
