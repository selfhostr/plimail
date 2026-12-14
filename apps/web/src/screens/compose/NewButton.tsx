// "Écrire" in the left column: the button opens the floating window, the icon beside it the window of its own.
import { Button, IconCompose } from '@plimail/ui';
import { Button as AriaButton } from 'react-aria-components';
import { t } from '../../strings.ts';
import { IconPopOut } from './icons.tsx';
import n from './NewButton.module.css';
import { openCompose } from './store.ts';

/** The address of the page that is Écrire alone in a browser window, empty. */
export const NEW_WINDOW_URL = '/compose?new=1';

export function openNewWindow(): boolean {
  return window.open(NEW_WINDOW_URL, '_blank', 'popup=yes,width=820,height=860') !== null;
}

export function NewButton({ className }: { className?: string }) {
  return (
    <div className={[n.split, className].filter(Boolean).join(' ')}>
      <Button
        variant="primary"
        icon={<IconCompose />}
        className={n.main}
        onPress={() => openCompose({ mode: 'new' })}
      >
        {t.compose}
      </Button>
      <AriaButton
        className={n.more}
        aria-label={t.composer.popOut}
        onPress={() => {
          openNewWindow();
        }}
      >
        <IconPopOut />
      </AriaButton>
    </div>
  );
}
