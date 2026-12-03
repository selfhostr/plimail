// The list, thread and message routes with the two flags the second round of actions reads, `is_pinned` and
// `is_muted`. The contract schemas drop fields they do not know, so until the contract carries them (asked on
// #49) these routes parse the same answers with the two optional fields kept. A server that does not send
// them reads as "not pinned, not muted". Delete this file when the contract has them.

import { route } from '@plimail/client';
import {
  FlatMessageList,
  MessageDetail,
  MessageListItem,
  ThreadedMessageList,
  ThreadListItem,
  ThreadMessage,
  ThreadResponse,
} from '@plimail/contract';
import { z } from 'zod';

const flags = { is_pinned: z.boolean().optional(), is_muted: z.boolean().optional() };

const listBase = route('mail.listMessages');
const threadBase = route('mail.getThread');
const messageBase = route('mail.getMessage');

export const listMessagesRoute = {
  ...listBase,
  responses: {
    ...listBase.responses,
    200: z.union([
      ThreadedMessageList.extend({ messages: z.array(ThreadListItem.extend(flags)) }),
      FlatMessageList.extend({ messages: z.array(MessageListItem.extend(flags)) }),
    ]),
  },
} as typeof listBase;

export const getThreadRoute = {
  ...threadBase,
  responses: {
    ...threadBase.responses,
    200: ThreadResponse.extend({ messages: z.array(ThreadMessage.extend(flags)) }),
  },
} as typeof threadBase;

export const getMessageRoute = {
  ...messageBase,
  responses: { ...messageBase.responses, 200: MessageDetail.extend(flags) },
} as typeof messageBase;
