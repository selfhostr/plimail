// The notifications this page made itself (`new Notification`): unlike those of the service worker, the browser gives no
// list of them, and they may outlive the page.
const shown = new Set<Notification>();

export function keepNote(note: Notification): Notification {
  shown.add(note);
  note.onclose = () => shown.delete(note);
  return note;
}

/** Nobody is signed in any more: they are not for whoever comes next. */
export function closeNotes(): void {
  for (const note of shown) note.close();
  shown.clear();
}
