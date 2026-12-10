import type { Shape } from '../../i18n/core.ts';
import type { agent as fr } from './extra.ts';

export const agent: Shape<typeof fr> = {
  browserOn: (browser: string, os: string) => `${browser} auf ${os}`,
};
