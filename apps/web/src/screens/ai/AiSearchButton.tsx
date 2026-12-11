// The AI button at the right of the search field: opens the Assistant column in search mode ("Chercher dans mes
// mails"). Hidden where the server offers no assistant at all; turned off or unset, the column says how to fix it.
import { Button, Tooltip, TooltipTrigger } from 'react-aria-components';
import s from './Ai.module.css';
import { noteOpener, useAssistantDock } from './dock.ts';
import { IconSparkle } from './icons.tsx';
import { isAvailable, useAiSettings } from './queries.ts';
import { ta } from './strings.ts';

export function AiSearchButton() {
  const settings = useAiSettings();
  const active = useAssistantDock((x) => x.open && x.mode === 'search');
  if (!settings.data || !isAvailable(settings.data)) return null;
  return (
    <TooltipTrigger delay={600}>
      <Button
        className={s.searchAi}
        aria-label={ta.search.button}
        aria-expanded={active}
        aria-controls={active ? 'assistant-dock' : undefined}
        onPress={(e) => {
          if (active) return useAssistantDock.getState().setOpen(false);
          noteOpener(e.target instanceof HTMLElement ? e.target : null);
          useAssistantDock.getState().openIn('search');
        }}
      >
        <IconSparkle />
      </Button>
      <Tooltip className={s.tooltip} offset={6}>
        {ta.search.button}
      </Tooltip>
    </TooltipTrigger>
  );
}
