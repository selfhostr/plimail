// Whether the welcome has been put aside in this browser, by whom: it is offered once, not at each load of the page.
const KEY = 'plimail.welcome.aside';

export function welcomeAside(userId: string | undefined): boolean {
  try {
    return userId !== undefined && localStorage.getItem(KEY) === userId;
  } catch {
    return false;
  }
}

export function putWelcomeAside(userId: string | undefined) {
  if (userId === undefined) return;
  try {
    localStorage.setItem(KEY, userId);
  } catch {}
}
