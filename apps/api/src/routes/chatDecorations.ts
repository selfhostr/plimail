// The decorations around the photos are gone (their images could not be licensed). These two routes are kept only for
// the apps already installed (iPhone 0.1.40, Android 0.1.37), which may still call them: nobody wears anything and
// nothing can be worn (specs/api/chat-decorations.md). The `chat_decorations` table is left as it is, unused.
import { chatDecorationsRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import { placeOf } from '../chat/people.ts';
import type { AppEnv } from '../env.ts';
import type { Api } from '../route.ts';
import { CHAT_NOT_FOUND } from './chat.ts';

export function registerChatDecorationRoutes(api: Api): void {
  const { deps } = api;
  const [directory, wear] = chatDecorationsRoutes;
  const outside = async (c: Context<AppEnv>) => !(await placeOf(deps.db, c.get('userId')));
  const notFound = { error: 'Not found', code: CHAT_NOT_FOUND };

  api.route(directory, async (c) => {
    if (await outside(c)) return c.json(notFound, 404);
    return c.json({ version: '', entries: [], taken: [] }, 200);
  });

  api.route(wear, async (c) => {
    if (await outside(c)) return c.json(notFound, 404);
    return c.json({ error: 'No decoration on this server', code: 'decorations_unavailable' }, 404);
  });
}
