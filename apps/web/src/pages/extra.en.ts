import type { Shape } from '../i18n/core.ts';
import type { cl as fr } from './extra.ts';

export const cl: Shape<typeof fr> = {
  news: [
    {
      title: 'Command palette',
      text: 'Ctrl+K (⌘K on a Mac) jumps to a folder, a screen or a setting, and runs an action.',
    },
    {
      title: 'Help and shortcuts',
      text: 'The ? key shows the shortcuts; the Help page adds the search operators and an FAQ.',
    },
    { title: 'Light theme', text: 'Light, dark or the system one, in Settings › General.' },
    {
      title: 'AI assistant',
      text: 'Summarize, reply, rephrase: off until you turn it on.',
    },
  ],
};
