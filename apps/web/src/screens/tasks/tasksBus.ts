// Commands from outside the screen (the ⌘K palette, a shortcut): « Nouvelle tâche » and « Nouvelle liste ».
// The screen that can do them listens; a command sent while no one listens is not kept.
import { useEffect, useEffectEvent } from 'react';

export type TasksCommand = 'newTask' | 'newList';

const EVENT = 'plimail:tasks-command';

export function emitTasksCommand(id: TasksCommand) {
  window.dispatchEvent(new CustomEvent<TasksCommand>(EVENT, { detail: id }));
}

export function useTasksCommand(id: TasksCommand, handler: () => void) {
  const run = useEffectEvent(handler);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<TasksCommand>).detail === id) run();
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [id]);
}
