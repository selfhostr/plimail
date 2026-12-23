export const pt = {
  causes: {
    blocked: 'Notifications are blocked: allow them in the site settings, left of the address.',
    dismissed: 'The browser’s question was left unanswered. Try again, then choose “Allow”.',
    service:
      'This browser’s notification service does not answer: it is turned off, or blocked by the network.',
    brave:
      'Brave ships with its notification service turned off. At brave://settings/privacy, turn on “Use Google services for push messaging”, then restart Brave.',
    unsupported: 'This browser has no push notifications, or not in a private window.',
    browser: 'This browser refused to subscribe to notifications.',
    not_configured: 'Push is not set up on this server: ask its administrator to define the VAPID keys.',
    session: 'Your session has expired. Sign in again, then retry.',
    refused: 'The server refused to register this browser.',
    server: 'The server could not register this browser. Try again in a moment.',
    offline: 'The server cannot be reached. Check your connection, then try again.',
    disable: 'Couldn’t turn off notifications. Try again in a moment.',
  },
  whileOpen: 'Meanwhile, Plimail notifies you on this computer while it is open in a tab.',
  detail: (name: string) => `Error: ${name}`,
  copy: 'Copy the address',
  copied: 'Address copied',
  retry: 'Try again',
  close: 'Close',
  card: {
    one: 'New message',
    many: (count: number) => `${count} new messages`,
    mention: 'You were mentioned',
  },
};
