import { defineFixtures } from './types.ts';

const NEW = 'new shape: the old backend answers its own report (specs/api/system.md#diagnosticsreport)';

/** Fixtures of the system routes that need a body (specs/api/system.md); the reads run bare. */
export default defineFixtures({
  'diagnostics.report': [
    { name: 'ok', body: { salt: 'ab12cd34ef56ab12cd34ef56ab12cd34' }, legacySkip: NEW },
    {
      name: 'bad salt',
      body: { salt: 'not hex' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
  ],
});
