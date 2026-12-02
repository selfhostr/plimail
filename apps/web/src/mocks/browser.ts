import { setupWorker } from 'msw/browser';
import { handlers } from './handlers.ts';

export async function startMockApi() {
  await setupWorker(...handlers).start({ onUnhandledFrame: 'bypass', quiet: true });
}
