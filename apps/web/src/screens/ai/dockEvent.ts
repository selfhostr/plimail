// The agenda says which event is open, as the reading pane does for a mail (dock.ts). An event opens in a popover,
// which React Aria makes modal: everything around it goes inert and a press outside closes it. The Assistant is
// what the user turns to while the event is open, so its panel and its button stay out of that: React Aria leaves
// alone what carries `data-react-aria-top-layer` (as its own toasts do).
import { useEffect } from 'react';
import type { Occurrence } from '../../app/api.ts';
import { type DockEvent, useAssistantDock } from './dock.ts';

const TOP_LAYER = 'data-react-aria-top-layer';

function reach(on: boolean) {
  // The panel, when it opens later, sets it on itself (AssistantDock).
  for (const el of document.querySelectorAll('#assistant-dock, [data-assistant]')) {
    if (on) el.setAttribute(TOP_LAYER, 'true');
    else el.removeAttribute(TOP_LAYER);
  }
}

const itemOf = (o: Occurrence): DockEvent => ({
  id: o.id,
  eventId: o.eventId,
  recurrenceId: o.recurrenceId,
  summary: o.summary,
  start: o.start,
  end: o.end,
  allDay: o.allDay,
  guests: [...(o.organizer && !o.organizerIsMe ? [o.organizer] : []), ...o.attendees].flatMap((p) =>
    p.email ? [{ name: p.name ?? null, email: p.email }] : [],
  ),
});

/** Called with what opens the popover, not after: React Aria looks at the page as the popover comes. */
export function showDockEvent(o: Occurrence): void {
  reach(true);
  useAssistantDock.getState().setEvent(itemOf(o));
}

/** The event is the assistant's context for as long as its details are open. */
export function usePublishDockEvent(o: Occurrence, open: boolean) {
  const { id, summary, start, end } = o;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new object at each read of the agenda; these say when it changed
  useEffect(() => {
    if (!open) return;
    showDockEvent(o);
    return () => {
      // Another event may have opened meanwhile: it is not this one's to close.
      if (useAssistantDock.getState().event?.id !== id) return;
      useAssistantDock.getState().setEvent(null);
      reach(false);
    };
  }, [open, id, summary, start, end]);
}
