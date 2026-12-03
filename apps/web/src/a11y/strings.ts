export const ta11y = {
  newMail: (added: number, total: number) =>
    `${added === 1 ? '1 nouveau mail' : `${added} nouveaux mails`}, ${total} non ${total === 1 ? 'lu' : 'lus'}`,
};
