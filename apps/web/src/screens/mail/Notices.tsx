import { t } from '../../strings.ts';
import { resetToasts, showToast } from '../../toast/store.ts';

export type NoticeTone = 'error' | 'info';

/**
 * Says something about an action, in the app's one notice (`toast/`). Errors stay until closed: a failure
 * that fades away unread is a silent one. Kept outside React so that an action that fails after the screen
 * changed folder still says so. The same text twice shows once.
 */
export function notify(text: string, tone: NoticeTone = 'error') {
  showToast({ slot: `notice:${text}`, text, tone, close: { label: t.messages.dismiss } });
}

export const resetNotices = resetToasts;
