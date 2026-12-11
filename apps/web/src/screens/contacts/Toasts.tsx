import { t } from '../../strings.ts';
import { showToast } from '../../toast/store.ts';

type Push = {
  text: string;
  /** A failure stays until closed: one that fades away unread is a silent one. */
  error?: boolean;
  action?: { label: string; run: () => void };
};

/** The contacts screen's notices, shown by the app's one notice (`toast/`). */
export function useToasts() {
  return {
    push: ({ text, error, action }: Push) => {
      showToast({
        text,
        tone: error ? 'error' : 'info',
        ...(action ? { actions: [action] } : {}),
        close: { label: t.contactsPage.dismiss },
      });
    },
  };
}
