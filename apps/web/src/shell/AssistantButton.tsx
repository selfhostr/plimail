// "Assistant", the one way into the AI assistant: a row of the left column just above the profile, in the style of
// its other items, with its shortcut. It opens beside what is in context (screens/ai/dock.ts, toggleAssistant).
import { Button } from 'react-aria-components';
import { toggleAssistant, useAssistantDock } from '../screens/ai/dock.ts';
import { IconSparkle } from '../screens/ai/icons.tsx';
import { shortcutLabel } from '../shortcuts/platform.ts';
import { t } from '../strings.ts';
import s from './AssistantButton.module.css';

export function AssistantButton() {
  const open = useAssistantDock((x) => x.open);
  const keys = shortcutLabel('J');
  return (
    <div className={s.wrap}>
      <Button
        className={s.item}
        aria-expanded={open}
        aria-controls={open ? 'assistant-dock' : undefined}
        aria-keyshortcuts="Control+J Meta+J"
        onPress={(e) => toggleAssistant(e.target instanceof HTMLElement ? e.target : null)}
      >
        <IconSparkle />
        <span className={s.label}>{t.assistant}</span>
        <kbd className={s.keys}>{keys}</kbd>
      </Button>
    </div>
  );
}
