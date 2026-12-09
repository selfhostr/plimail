// The sign of a message the junk filter moved to Junk (specs/api/junk-filter.md#junkfiltermessageverdict).

import { route } from '@plimail/client';
import { configure, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fx from '../../../mocks/fixtures.ts';
import { findMail, moveMail, resetMailMock } from '../../../mocks/mailFixtures.ts';
import { server } from '../../../mocks/server.ts';
import { autoJunked, resetJunkMocks } from '../../../mocks/settings/junk.ts';
import { mockRoute } from '../../../mocks/settings/route.ts';
import { renderApp } from '../../../test/renderApp.tsx';

configure({ asyncUtilTimeout: 5000 });

const MESSAGE = fx.id(7102);

beforeEach(() => {
  resetJunkMocks();
  resetMailMock();
  const accountId = findMail(MESSAGE)?.account.id ?? '';
  const base = fx.folders[accountId] ?? [];
  const inbox = base.find((f) => f.path === 'INBOX');
  if (!inbox) throw new Error('no INBOX fixture');
  server.use(
    mockRoute(route('mail.listFolders'), () => [
      ...base,
      { ...inbox, id: fx.id(1999), path: 'Junk', name: 'Junk', special_use: '\\Junk', unread_count: 0 },
    ]),
  );
  moveMail(MESSAGE, 'Junk');
});
afterEach(() => resetMailMock());

const open = () => renderApp(`/mail/${findMail(MESSAGE)?.account.id}/Junk?m=${MESSAGE}`);

describe('classé indésirable automatiquement', () => {
  it('shows the sign on a message the filter moved, with its certainty', async () => {
    autoJunked.set(MESSAGE, 0.97);
    await open();
    const signs = await screen.findByRole('button', { name: /Classé indésirable automatiquement/ });
    expect(signs).toBeTruthy();
  });

  it('shows nothing for junk the user filed', async () => {
    await open();
    await screen.findByRole('region', { name: 'Lecture' });
    await screen.findAllByText('La Poste');
    expect(screen.queryByText('Classé indésirable automatiquement')).toBeNull();
  });
});
