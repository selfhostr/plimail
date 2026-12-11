import type { Shape } from '../../../i18n/core.ts';
import type { am as fr } from './strings.ts';

export const am: Shape<typeof fr> = {
  menu: (who: string) => `Address of ${who}`,
  copy: 'Copy address',
  copied: 'Address copied',
  copyFailed: 'The address could not be copied.',
  write: 'Write to…',
  everyone: 'All recipients',
};
