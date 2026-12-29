// Decorations around the team chat photos were removed (their images could not be licensed). These two routes are kept
// only for the apps already installed (iPhone 0.1.40, Android 0.1.37): the answers say « no decoration ». Behaviour:
// specs/api/chat-decorations.md.
import { z } from 'zod';
import { CodedErrorBody, ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/chat-decorations.md';

export const chatDecorationsRoutes = defineRoutes([
  {
    id: 'chat.decorationDirectory',
    method: 'GET',
    path: '/api/chat/decorations/directory',
    auth: 'session',
    responses: {
      /** Always empty. The shape is the one the installed apps decode. */
      200: z.object({
        version: z.string(),
        entries: z.array(
          z.object({ userId: z.string(), address: z.string().nullable(), decoration: z.string() }),
        ),
        taken: z.array(z.string()),
      }),
      401: ErrorBody,
      404: CodedErrorBody,
    },
    spec: `${SPEC}#chatdecorationdirectory`,
  },
  {
    id: 'chat.wearDecoration',
    method: 'PUT',
    path: '/api/chat/profile/decoration',
    auth: 'session',
    body: z.object({ decoration: z.string().max(32).nullable() }),
    responses: {
      401: ErrorBody,
      /** Always `decorations_unavailable` for a member: nothing can be worn. */
      404: CodedErrorBody,
    },
    spec: `${SPEC}#chatweardecoration`,
  },
]);
