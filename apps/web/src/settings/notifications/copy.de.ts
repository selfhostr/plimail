export const pt = {
  causes: {
    blocked: 'Benachrichtigungen sind blockiert: in den Website-Einstellungen links der Adresse erlauben.',
    dismissed: 'Die Frage des Browsers blieb unbeantwortet. Erneut versuchen und „Zulassen“ wählen.',
    service:
      'Der Benachrichtigungsdienst dieses Browsers antwortet nicht: Er ist ausgeschaltet oder wird vom Netzwerk blockiert.',
    brave:
      'Brave liefert seinen Benachrichtigungsdienst ausgeschaltet aus. Unter brave://settings/privacy „Google-Dienste für Push-Nachrichten verwenden“ einschalten, dann Brave neu starten.',
    unsupported: 'Dieser Browser kennt keine Push-Benachrichtigungen, oder nicht in einem privaten Fenster.',
    browser: 'Dieser Browser hat das Abonnieren der Benachrichtigungen abgelehnt.',
    not_configured:
      'Push ist auf diesem Server nicht eingerichtet: Den Administrator bitten, die VAPID-Schlüssel zu definieren.',
    session: 'Die Sitzung ist abgelaufen. Erneut anmelden, dann noch einmal versuchen.',
    refused: 'Der Server hat diesen Browser nicht angenommen.',
    server: 'Der Server konnte diesen Browser nicht registrieren. In einem Moment erneut versuchen.',
    offline: 'Der Server ist nicht erreichbar. Verbindung prüfen, dann erneut versuchen.',
    disable: 'Benachrichtigungen konnten nicht ausgeschaltet werden. In einem Moment erneut versuchen.',
  },
  whileOpen: 'Bis dahin benachrichtigt Plimail auf diesem Computer, solange es in einem Tab geöffnet ist.',
  detail: (name: string) => `Fehler: ${name}`,
  copy: 'Adresse kopieren',
  copied: 'Adresse kopiert',
  retry: 'Erneut versuchen',
  close: 'Schliessen',
  card: {
    one: 'Neue Nachricht',
    many: (count: number) => `${count} neue Nachrichten`,
    mention: 'Du wurdest erwähnt',
  },
};
