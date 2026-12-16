// "Assistant", the one way into the AI assistant: an icon in the app switcher, right of the calendar, so that it is
// one click away in Courrier, Agenda and Contacts alike. It opens beside what is in context (screens/ai/dock.ts,
// toggleAssistant), also with Ctrl/⌘ J.
import { Button } from 'react-aria-components';
import { toggleAssistant, useAssistantDock } from '../screens/ai/dock.ts';
import { IconSparkle } from '../screens/ai/icons.tsx';
import { t } from '../strings.ts';
import s from './AssistantButton.module.css';

export function AssistantButton() {
  const open = useAssistantDock((x) => x.open);
  return (
    <Button
      className={s.item}
      aria-label={t.assistant}
      aria-expanded={open}
      aria-controls={open ? 'assistant-dock' : undefined}
      aria-keyshortcuts="Control+J Meta+J"
      onPress={(e) => toggleAssistant(e.target instanceof HTMLElement ? e.target : null)}
    >
      <IconSparkle />
    </Button>
  );
}
